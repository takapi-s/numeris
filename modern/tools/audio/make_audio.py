#!/usr/bin/env python3
"""numeris: チル系 BGM / 効果音の手続き生成（ノイズを抑えた 3 案）。

試作 `bgm_chill_30s.wav` が「ノイズが多く、聞けたものじゃない」と評価されたため、
①層別ステムでノイズ源を実測 → ②各層を分離して個別にオン/オフできる形に作り直した。
測定結果と判断は `modern/docs/audio-plan.md` §11。

測って分かった旧実装のノイズ源（measured, 2026-11-30）:
  - tanh(drive=1.15) に **ピーク 1.075（0 dBFS 超）** で入り、線形利得換算の誤差が
    -25.3 dB（≒ THD 5.4%）、しかも 20–2kHz（キック/ベース）に集中していた → 硬い歪み
  - ハットがホワイトノイズの**一次差分**（+6dB/oct）で 64 発、スネアは生ノイズ。
    3kHz 以上のピークが層の段階で -22 dBFS。
  - ヒス層 -50 dBFS（スペクトル平坦度 0.16 = ほぼ白色雑音）が 30 秒ずっと鳴る。
  - クラックル 6 個/秒 × 60 サンプル、8kHz 以上のエネルギーが 64%。

作り直しの方針:
  - 歪み段は tanh ではなく**ピークリミッター**（利得のみ・高調波を作らない）が既定。
    `--drive 1.15` のように明示したときだけ tanh を通す。
  - ノイズは `--hiss`（dBFS / off）、`--crackle`（個/秒）で**層として独立**に持つ。既定 off。
  - エレピはアタック 60–75ms の raised-cosine、減衰は長く。打鍵の「カン」を消す。
  - リバーブは**合成 IR**（指数減衰ノイズ）を作り、ffmpeg の `afir` で畳み込む。
  - 出力は 30.000 秒ちょうど・96kbps モノラル MP3・ループ可（末尾を先頭へ折り返す）。

依存: Python 標準ライブラリ + ffmpeg（`afir` フィルタ）。numpy / scipy / sox 不使用。

使い方:
    python3 modern/tools/audio/make_audio.py                      # V1/V2/V3 + SFX
    python3 modern/tools/audio/make_audio.py --variants P1,P2,P3 --only bgm  # ポップ案
    python3 modern/tools/audio/make_audio.py --variants V1        # 1 案だけ
    python3 modern/tools/audio/make_audio.py --hiss 0 --drive 1.0 # 層を止める／歪みを戻す
    python3 modern/tools/audio/make_audio.py --stems /tmp/stems   # 層別 WAV も書き出す
    python3 modern/tools/audio/make_audio.py --wav-only           # 継ぎ目解析用

案ごとにテンポを持つ（V1-V3 は 64BPM、P1 96 / P2 88 / P3 104）。
30.000 秒を 4/4 の小節に割り切れる BPM だけを受け付ける（`tempo_grid` が弾く）。

既定の出力先は `modern/cache/audio-proto/`（`.gitignore` 済み・コミットしない）。
"""

from __future__ import annotations

import argparse
import array
import math
import os
import random
import shutil
import subprocess
import sys
import tempfile
import wave

SR = 44100
TWO_PI = 2.0 * math.pi

DUR = 30.0                       # 全案で 30.000 秒ちょうど
N = int(round(DUR * SR))         # 1323000
TAIL = int(2.5 * SR)             # ループ折り返し用の余韻バッファ

# (コード名, ボイシング, ベースのルート MIDI)
# チル進行: 64BPM × 8 小節 = 30.000s
CHILL_PROGRESSION = [
    ("Fmaj7",  [53, 57, 60, 64], 41),
    ("Am7",    [57, 60, 64, 67], 45),
    ("Dm7",    [50, 53, 57, 60], 38),
    ("Gm7",    [55, 58, 62, 65], 43),
    ("Fmaj7",  [53, 57, 60, 64], 41),
    ("Am7",    [57, 60, 64, 67], 45),
    ("Bbmaj7", [58, 62, 65, 69], 46),
    ("C7",     [60, 64, 67, 70], 48),
]

# ポップ進行 I–V–vi–IV（C–G–Am–F）。7th は使わない（三和音のみ）。
POP_CYCLE = [
    ("C",  [60, 64, 67], 36),
    ("G",  [59, 62, 67], 43),
    ("Am", [57, 60, 64], 45),
    ("F",  [57, 60, 65], 41),
]
POP_CADENCE = {"G": ("G", [59, 62, 67], 43), "F": ("F", [57, 60, 65], 41)}


def tempo_grid(bpm: float) -> tuple[float, float, int]:
    """30.000 秒を 4/4 の小節に割り切れるか確かめ、(拍, 小節, 小節数) を返す。

    30 秒で小節数が整数になるのは BPM = 8 × 小節数 のときだけ（64→8, 96→12, 104→13）。
    割り切れない BPM は継ぎ目が小節の途中に落ちるので、生成前に弾く。
    """
    beat = 60.0 / bpm
    bar = 4.0 * beat
    bars = int(round(DUR / bar))
    if bars <= 0 or abs(bars * bar - DUR) > 1e-6:
        raise ValueError(f"BPM {bpm} は 30.000 秒で小節に割り切れない（{DUR / bar:.3f} 小節）")
    return beat, bar, bars


def build_progression(spec: dict) -> list[tuple[str, list[int], int]]:
    """案ごとのコード列。小節数と一致し、末尾はループ頭（I）へ戻る形にする。

    4 小節進行（I–V–vi–IV）を繰り返し、端数は `tail`（V など）で埋める。
    端数を先頭 3 和音で埋めると vi 終わり → I 頭の相対長短で自然につながる。
    """
    if spec.get("prog") == "chill":
        return CHILL_PROGRESSION
    _, _, bars = tempo_grid(spec["bpm"])
    full, rem = divmod(bars, len(POP_CYCLE))
    tail_names = spec.get("tail")
    tail = [POP_CADENCE[n] for n in tail_names] if tail_names else POP_CYCLE[:rem]
    chords = POP_CYCLE * full + tail
    if len(chords) != bars:
        raise ValueError(f"{spec.get('id')}: コード数 {len(chords)} != 小節数 {bars}")
    return chords

# 3 案の性格。数値はすべてここ 1 か所で決める（報告の表と同じ値）。
VARIANTS = {
    "V1": dict(
        label="clean",
        style="beat", bpm=64.0, prog="chill",
        ep_att=0.075, ep_tau=1.55, ep_amp=0.155,
        ep_partials=((1.0, 1.0, 1.0), (2.0, 0.20, 0.55), (3.0, 0.05, 0.30), (4.0, 0.055, 0.12)),
        pad_att=0.55, pad_amp=0.045,
        bass_amp=0.205,
        kick=0.30, brush=0.050, hat=0.018, hat_band=(4000.0, 8000.0),
        rt60=1.30, reverb_dry=1.0, reverb_wet=0.30,
        lowpass=9000.0, hiss_db=None, crackle=0.0, wow_pct=0.0, drive=0.0,
        peak_db=-3.0, target_rms=-18.0,
    ),
    "V2": dict(
        label="softlofi",
        style="beat", bpm=64.0, prog="chill",
        ep_att=0.060, ep_tau=1.30, ep_amp=0.150,
        ep_partials=((1.0, 1.0, 1.0), (2.0, 0.28, 0.55), (3.0, 0.10, 0.30), (4.0, 0.06, 0.12)),
        pad_att=0.45, pad_amp=0.040,
        bass_amp=0.210,
        kick=0.27, brush=0.050, hat=0.011, hat_band=(3500.0, 7000.0),
        rt60=1.15, reverb_dry=1.0, reverb_wet=0.26,
        lowpass=5500.0, hiss_db=-58.0, crackle=0.6, wow_pct=0.0012, drive=0.6,
        peak_db=-3.0, target_rms=-18.0,
    ),
    "V3": dict(
        label="ambient",
        style="ambient", bpm=64.0, prog="chill",
        ep_att=0.020, ep_tau=2.60, ep_amp=0.060,
        ep_partials=((1.0, 1.0, 1.0), (2.0, 0.12, 0.60), (3.0, 0.03, 0.30), (4.0, 0.02, 0.15)),
        pad_att=1.20, pad_amp=0.058,
        bass_amp=0.100,
        kick=0.0, brush=0.0, hat=0.0, hat_band=(5000.0, 9000.0),
        rt60=2.10, reverb_dry=1.0, reverb_wet=0.45,
        lowpass=8000.0, hiss_db=None, crackle=0.0, wow_pct=0.0, drive=0.0,
        peak_db=-3.0, target_rms=-21.0, breath_s=1.4,
    ),
    # --- ポップ案（2026-11-30 追加）。チル寄りだった V1-V3 を明るく前向きに振る。
    # 歪みは使わない（drive=0 でリミッターのみ）。ノイズ系パーカッションも無し。
    "P1": dict(
        label="bright",
        style="pop", prog="pop", bpm=96.0,
        arp_amp=0.220, arp_pattern=(0, 1, 2, 3, 2, 1, 2, 1),
        pluck_att=0.005, pluck_tau=0.28,
        mel_inst="marimba", mel_amp=0.130, mel_att=0.004, mel_tau=0.30,
        melody=((1, 4, 79), (3, 2, 81), (5, 6, 84), (7, 4, 76), (9, 2, 79), (11, 2, 74)),
        pad_att=0.30, pad_amp=0.026,
        bass_amp=0.145, bass_gate=0.85, bass_pattern=(0, None, 0, 12, 0, None, 0, 12),
        kick=0.200, kick_steps=(0, 4, 8, 12), clap=0.100, hat=0.055,
        hat_band=(5500.0, 9500.0),
        rt60=1.00, reverb_dry=1.0, reverb_wet=0.20,
        lowpass=13000.0, hiss_db=None, crackle=0.0, wow_pct=0.0, drive=0.0,
        breath_s=0.70, peak_db=-3.0, target_rms=-18.0,
    ),
    "P2": dict(
        label="chillpop",
        style="pop", prog="pop", bpm=88.0,
        arp_amp=0.200, arp_pattern=(0, 1, 2, 1, 0, 1, 2, 3),
        pluck_att=0.007, pluck_tau=0.34,
        mel_inst="bell", mel_amp=0.120, mel_att=0.008, mel_tau=0.55,
        melody=((1, 5, 79), (3, 3, 84), (5, 7, 81), (7, 5, 76), (9, 3, 79)),
        pad_att=0.40, pad_amp=0.032,
        bass_amp=0.140, bass_gate=0.95, bass_pattern=(0, None, 0, 12, 0, None, 0, 12),
        kick=0.170, kick_steps=(0, 8), clap=0.060, hat=0.035,
        hat_band=(4500.0, 8000.0),
        rt60=1.10, reverb_dry=1.0, reverb_wet=0.22,
        lowpass=12000.0, hiss_db=None, crackle=0.0, wow_pct=0.0, drive=0.0,
        breath_s=0.70, peak_db=-3.0, target_rms=-19.0,
    ),
    "P3": dict(
        label="upbeat",
        style="pop", prog="pop", bpm=104.0, tail=("G",),
        arp_amp=0.210, arp_pattern=(0, 2, 1, 2, 3, 2, 1, 2),
        pluck_att=0.004, pluck_tau=0.24,
        mel_inst="marimba", mel_amp=0.120, mel_att=0.004, mel_tau=0.26,
        melody=((0, 6, 76), (1, 4, 79), (2, 6, 84), (4, 2, 81), (5, 6, 79),
                (6, 4, 76), (8, 6, 84), (9, 4, 81), (10, 6, 79), (11, 2, 76)),
        pad_att=0.26, pad_amp=0.024,
        bass_amp=0.150, bass_gate=0.80, bass_pattern=(0, 12, 0, 7, 0, 12, 0, 12),
        kick=0.190, kick_steps=(0, 4, 8, 12), clap=0.090, hat=0.062,
        hat_band=(6000.0, 10000.0),
        rt60=0.95, reverb_dry=1.0, reverb_wet=0.18,
        lowpass=14000.0, hiss_db=None, crackle=0.0, wow_pct=0.0, drive=0.0,
        breath_s=0.70, peak_db=-3.0, target_rms=-18.0,
    ),
}


# ---------------------------------------------------------------- utilities

def midi_to_freq(m: float) -> float:
    return 440.0 * (2.0 ** ((m - 69.0) / 12.0))


def one_pole_lowpass(buf: list[float], fc: float) -> None:
    a = 1.0 - math.exp(-TWO_PI * fc / SR)
    y = buf[0] if buf else 0.0
    for i in range(len(buf)):
        y += a * (buf[i] - y)
        buf[i] = y


def one_pole_highpass(buf: list[float], fc: float) -> None:
    a = math.exp(-TWO_PI * fc / SR)
    y = 0.0
    px = buf[0] if buf else 0.0
    for i in range(len(buf)):
        x = buf[i]
        y = a * (y + x - px)
        px = x
        buf[i] = y


def band(buf: list[float], lo: float, hi: float) -> list[float]:
    """2 次相当のバンドパス（HP → LP → HP → LP）。ノイズ系の音色を作るとき用。"""
    out = list(buf)
    one_pole_highpass(out, lo)
    one_pole_lowpass(out, hi)
    one_pole_highpass(out, lo)
    one_pole_lowpass(out, hi)
    return out


def tape_wow(buf: list[float], rate_hz: float = 0.55, depth_pct: float = 0.0012) -> None:
    """テープのワウ・フラッタ（可変ディレイ）。V2 のみ・ごく浅く。"""
    if depth_pct <= 0.0:
        return
    depth_s = depth_pct / (TWO_PI * rate_hz)
    n = len(buf)
    out = [0.0] * n
    for i in range(n):
        d = depth_s * math.sin(TWO_PI * rate_hz * i / SR) * SR
        pos = i - d
        if pos <= 0.0:
            out[i] = buf[0]
            continue
        i0 = int(pos)
        if i0 >= n - 1:
            out[i] = buf[n - 1]
            continue
        fr = pos - i0
        out[i] = buf[i0] * (1.0 - fr) + buf[i0 + 1] * fr
    buf[:] = out


# ---------------------------------------------------------------- instruments
# 共通の包絡: 立ち上がりは raised-cosine（打鍵の「カン」を作らない）

def _attack(t: float, att: float) -> float:
    if att <= 0.0 or t >= att:
        return 1.0
    return 0.5 - 0.5 * math.cos(math.pi * t / att)


def add_ep(buf, start, dur, freq, amp, att=0.07, tau=1.55,
           partials=((1.0, 1.0, 1.0), (2.0, 0.20, 0.55), (3.0, 0.05, 0.30), (4.0, 0.05, 0.12)),
           detune=0.0, release=0.18):
    """丸いエレピ。partials は (倍音, 音量, 減衰倍率)。

    アタックを遅らせ、減衰を長くとる（硬い「カン」を消す）。
    高次倍音ほど速く減衰させると、打鍵直後だけ「タイン」の抜けが出て、
    余韻は丸いままになる（= 2–6kHz をノイズに頼らず確保する）。
    """
    n = int(dur * SR)
    end = min(len(buf), start + n)
    if end <= start:
        return
    w = TWO_PI * freq * (1.0 + detune)          # rad/秒（t は秒）
    p_env = [1.0] * len(partials)
    p_k = [math.exp(-1.0 / (SR * tau * ts)) for (_, _, ts) in partials]
    for i in range(start, end):
        t = (i - start) / SR
        env = _attack(t, att) * math.exp(-t / tau)
        rem = dur - t
        if rem < release:
            env *= rem / release
        if t > att and env < 1e-6:
            break
        v = 0.0
        for j, (mult, g, _) in enumerate(partials):
            v += g * p_env[j] * math.sin(w * mult * t + 0.6)
            p_env[j] *= p_k[j]
        buf[i] += amp * env * v


def add_bass(buf, start, dur, freq, amp, att=0.030):
    """丸いベース。基音 + 弱い 2 倍音。アタック 30ms で低域の歪みを作らない。"""
    n = int(dur * SR)
    end = min(len(buf), start + n)
    if end <= start:
        return
    w = TWO_PI * freq                            # rad/秒（t は秒）
    for i in range(start, end):
        t = (i - start) / SR
        env = _attack(t, att) * (0.55 + 0.45 * math.exp(-t / 0.55))
        rem = dur - t
        if rem < 0.12:
            env *= rem / 0.12
        buf[i] += amp * env * (math.sin(w * t) + 0.16 * math.sin(2.0 * w * t))


def add_pad(buf, start, dur, freqs, amp, att=0.55):
    """パッド。ゆっくり開き、ゆっくり閉じる。"""
    n = int(dur * SR)
    end = min(len(buf), start + n)
    if end <= start:
        return
    for i in range(start, end):
        t = (i - start) / SR
        env = _attack(t, att)
        rem = dur - t
        if rem < 0.7:
            env *= rem / 0.7
        trem = 1.0 + 0.06 * math.sin(TWO_PI * 0.23 * t)
        v = 0.0
        for f, g in freqs:
            v += g * math.sin(TWO_PI * f * t)
        buf[i] += amp * env * trem * v


def add_kick(buf, start, amp):
    """柔らかいキック。立ち上がり 8ms の raised-cosine、低域だけ。"""
    if amp <= 0.0:
        return
    n = int(0.45 * SR)
    end = min(len(buf), start + n)
    ph = 0.0
    for i in range(start, end):
        t = (i - start) / SR
        f = 46.0 + 68.0 * math.exp(-t / 0.040)
        ph += TWO_PI * f / SR
        env = _attack(t, 0.008) * math.exp(-t / 0.17)
        buf[i] += amp * env * math.sin(ph)


def add_brush(buf, start, amp, rng, lo=1400.0, hi=4200.0):
    """ブラシのスネア。生のホワイトノイズではなく帯域を絞る（シャリ感を抑える）。"""
    if amp <= 0.0:
        return
    n = int(0.20 * SR)
    end = min(len(buf), start + n)
    a_hi = 1.0 - math.exp(-TWO_PI * hi / SR)
    a_lo = math.exp(-TWO_PI * lo / SR)
    lp = 0.0
    px = 0.0
    hp = 0.0
    for i in range(start, end):
        t = (i - start) / SR
        env = _attack(t, 0.004) * math.exp(-t / 0.055)
        x = rng.uniform(-1.0, 1.0)
        lp += a_hi * (x - lp)                  # LP(hi)
        hp = a_lo * (hp + lp - px)             # HP(lo)
        px = lp
        buf[i] += amp * env * hp


def add_hat(buf, start, amp, rng, lo=5000.0, hi=9000.0):
    """ハイハット。一次差分（+6dB/oct の白色雑音）ではなく 5–9kHz に絞ったノイズ。"""
    if amp <= 0.0:
        return
    n = int(0.09 * SR)
    end = min(len(buf), start + n)
    a_hi = 1.0 - math.exp(-TWO_PI * hi / SR)
    a_lo = math.exp(-TWO_PI * lo / SR)
    lp = 0.0
    px = 0.0
    acc_hp = 0.0
    for i in range(start, end):
        t = (i - start) / SR
        env = _attack(t, 0.002) * math.exp(-t / 0.010)
        x = rng.uniform(-1.0, 1.0)
        lp += a_hi * (x - lp)                     # LP(9k)
        acc_hp = a_lo * (acc_hp + lp - px)        # HP(5k)
        px = lp
        buf[i] += amp * env * acc_hp


def add_bell(buf, start, dur, freq, amp, att=0.010, tau=0.55, mod_depth=0.35):
    """柔らかいベル（FM）。アタックを均し、変調指数を下げて金属感を弱める。"""
    n = int(dur * SR)
    end = min(len(buf), start + n)
    if end <= start:
        return
    w = TWO_PI * freq                            # rad/秒（t は秒）
    for i in range(start, end):
        t = (i - start) / SR
        env = _attack(t, att) * math.exp(-t / tau)
        rem = dur - t
        if rem < 0.15:
            env *= rem / 0.15
        if t > att and env < 1e-6:
            break
        mod = mod_depth * math.exp(-t / 0.25) * math.sin(w * 1.41 * t)
        buf[i] += amp * env * math.sin(w * t + mod)


def add_pluck(buf, start, dur, freq, amp, att=0.005, tau=0.28,
              partials=((1.0, 1.0, 1.0), (2.0, 0.45, 0.70), (3.0, 0.26, 0.50),
                        (4.0, 0.13, 0.35), (5.0, 0.06, 0.25))):
    """プラック（8 分アルペジオ用）。アタック 5ms・減衰は短く、倍音を残して明るい。

    アタックは raised-cosine で 5ms かけて開く（硬い「パチッ」を作らない）。
    高次倍音ほど速く減衰させ、立ち上がりだけ明るく、余韻は濁らせない。
    """
    n = int(dur * SR)
    end = min(len(buf), start + n)
    if end <= start:
        return
    w = TWO_PI * freq
    p_env = [1.0] * len(partials)
    p_k = [math.exp(-1.0 / (SR * tau * ts)) for (_, _, ts) in partials]
    for i in range(start, end):
        t = (i - start) / SR
        env = _attack(t, att) * math.exp(-t / tau)
        rem = dur - t
        if rem < 0.08:
            env *= rem / 0.08
        if t > att and env < 1e-6:
            break
        v = 0.0
        for j, (mult, g, _) in enumerate(partials):
            v += g * p_env[j] * math.sin(w * mult * t + 0.4)
            p_env[j] *= p_k[j]
        buf[i] += amp * env * v


def add_marimba(buf, start, dur, freq, amp, att=0.004, tau=0.26):
    """マリンバ。基音 + 4 倍音（マリンバの特徴） + 弱い 10 倍音。"""
    n = int(dur * SR)
    end = min(len(buf), start + n)
    if end <= start:
        return
    w = TWO_PI * freq
    for i in range(start, end):
        t = (i - start) / SR
        env = _attack(t, att) * math.exp(-t / tau)
        rem = dur - t
        if rem < 0.10:
            env *= rem / 0.10
        if t > att and env < 1e-6:
            break
        v = (math.sin(w * t)
             + 0.30 * math.exp(-t / 0.050) * math.sin(4.0 * w * t)
             + 0.07 * math.exp(-t / 0.020) * math.sin(10.0 * w * t))
        buf[i] += amp * env * v


def add_clap(buf, start, amp, rng, lo=1200.0, hi=3600.0):
    """クラップ。帯域を絞った短いノイズバースト 3 連 + 減衰する本体。

    生の白色雑音は鳴らさない。1 次 HP/LP を 2 段通した帯域ノイズに、
    11ms 間隔の 3 連バーストと指数減衰の包絡を掛ける（2・4 拍用）。
    """
    if amp <= 0.0:
        return
    n = int(0.22 * SR)
    end = min(len(buf), start + n)
    a_hi = 1.0 - math.exp(-TWO_PI * hi / SR)
    a_lo = math.exp(-TWO_PI * lo / SR)
    lp1 = px1 = hp1 = 0.0
    lp2 = px2 = hp2 = 0.0
    for i in range(start, end):
        t = (i - start) / SR
        x = rng.uniform(-1.0, 1.0)
        lp1 += a_hi * (x - lp1)
        hp1 = a_lo * (hp1 + lp1 - px1)
        px1 = lp1
        lp2 += a_hi * (hp1 - lp2)
        hp2 = a_lo * (hp2 + lp2 - px2)
        px2 = lp2
        env = 0.0
        for b in (0.0, 0.011, 0.023):
            if t >= b:
                env = max(env, math.exp(-(t - b) / 0.009))
        env = max(env, 0.55 * math.exp(-t / 0.070)) * _attack(t, 0.0015)
        buf[i] += amp * env * hp2


def add_air(buf, start, dur, amp, rng, f_from=600.0, f_to=2400.0):
    """空気感のスウッシュ（SFX 用）。"""
    n = int(dur * SR)
    end = min(len(buf), start + n)
    if end <= start:
        return
    lp = 0.0
    for i in range(start, end):
        t = (i - start) / SR
        u = t / dur
        fc = f_from + (f_to - f_from) * (u ** 0.7)
        a = 1.0 - math.exp(-TWO_PI * fc / SR)
        lp += a * (rng.uniform(-1.0, 1.0) - lp)
        env = math.sin(math.pi * u) ** 1.6
        buf[i] += amp * env * lp


# ---------------------------------------------------------------- layers

def add_hiss(buf, start, dur, db, rng, fc=3500.0):
    """ヒス層。オン/オフできる独立層（既定 off, V2 は -58dBFS）。"""
    if db is None:
        return
    n = int(dur * SR)
    end = min(len(buf), start + n)
    seg = [rng.uniform(-1.0, 1.0) for _ in range(max(0, end - start))]
    one_pole_lowpass(seg, fc)
    one_pole_lowpass(seg, fc)
    one_pole_highpass(seg, 600.0)
    rms = math.sqrt(sum(v * v for v in seg) / max(1, len(seg)))
    g = (10 ** (db / 20.0)) / max(rms, 1e-9)
    for i, v in enumerate(seg):
        buf[start + i] += g * v


def add_crackle(buf, start, dur, rate, rng, amp=0.0012):
    """盤面の傷。短いインパルスを控えめに（既定 off, V2 は 0.6 個/秒）。"""
    if rate <= 0.0:
        return
    n_min, n_max = int(start), min(len(buf), int((start + dur) * SR))
    count = int(round((n_max - n_min) / SR * rate))
    for _ in range(count):
        pos = rng.randrange(n_min, max(n_min + 1, n_max - 12))
        a = amp * rng.uniform(0.4, 1.0)
        sign = 1.0 if rng.random() > 0.5 else -1.0
        for i in range(6):
            buf[pos + i] += sign * a * math.exp(-i / 2.0)


# ---------------------------------------------------------------- arrangement

def render_bgm(spec: dict, seed: int = 20261130, breath: bool = True) -> dict[str, list[float]]:
    """層ごとのバッファを返す（和＝ミックス）。テンポと小節数は案ごと（spec["bpm"]）。"""
    beat, bar_len, bars = tempo_grid(spec["bpm"])
    chords = build_progression(spec)
    L = {k: [0.0] * (N + TAIL) for k in ("keys", "pad", "bass", "drums", "noise")}
    rng = random.Random(seed)
    hard_end = (DUR - spec.get("breath_s", 0.55)) if breath else DUR  # 息継ぎ: 全楽器が止まる時刻

    def place(layer, t0, dur, fn, *a, **kw):
        """dur=None は「時間長を引数に取らない楽器」（kick / clap / hat）。"""
        if t0 >= hard_end:
            return
        if dur is None:
            fn(L[layer], int(t0 * SR), *a, **kw)
            return
        d = min(dur, hard_end - t0)
        if d <= 0.02:
            return
        fn(L[layer], int(t0 * SR), d, *a, **kw)

    if spec["style"] == "pop":
        for bar, (name, notes, bass_m) in enumerate(chords):
            t0 = bar * bar_len
            # パッドは薄く敷くだけ（主役は 8 分のアルペジオ）
            place("pad", t0, bar_len + 0.10, add_pad,
                  [(midi_to_freq(m + 12), 0.30) for m in notes],
                  spec["pad_amp"], att=spec["pad_att"])

            # 8 分のアルペジオ（プラック）。1・3 拍を強く。
            tones = notes + [notes[0] + 12]
            for s in range(8):
                j = spec["arp_pattern"][s % len(spec["arp_pattern"])]
                acc = 1.0 if s in (0, 4) else 0.70
                place("keys", t0 + s * 0.5 * beat, 0.8 * beat, add_pluck,
                      midi_to_freq(tones[j]), spec["arp_amp"] * acc,
                      att=spec["pluck_att"], tau=spec["pluck_tau"])

            # 8 分のベース（ルート + オクターブ。案によっては 5 度も）
            for s, off in enumerate(spec["bass_pattern"]):
                if off is None:
                    continue
                amp = spec["bass_amp"] * (1.0 if off == 0 else 0.60)
                place("bass", t0 + s * 0.5 * beat, spec["bass_gate"] * beat, add_bass,
                      midi_to_freq(bass_m + off), amp, att=0.012)

            # ドラム: キック（案ごとの位置）・2/4 にクラップ・8 分ハット
            if not breath or bar < bars - 1:
                for s in spec["kick_steps"]:
                    place("drums", t0 + s * 0.25 * beat, None, add_kick, spec["kick"])
                for b in (1, 3):
                    place("drums", t0 + b * beat, None, add_clap, spec["clap"], rng)
                for h in range(8):
                    acc = spec["hat"] if h % 2 == 1 else spec["hat"] * 0.55
                    place("drums", t0 + h * 0.5 * beat, None, add_hat, acc, rng,
                          lo=spec["hat_band"][0], hi=spec["hat_band"][1])

        # 旋律（マリンバ / ベル）。疎らに置く。
        mel_fn = add_bell if spec.get("mel_inst") == "bell" else add_marimba
        for bar_idx, eighth, midi_note in spec.get("melody", ()):
            if bar_idx >= bars:
                continue
            place("keys", bar_idx * bar_len + eighth * 0.5 * beat, 2.2 * beat, mel_fn,
                  midi_to_freq(midi_note), spec["mel_amp"],
                  att=spec["mel_att"], tau=spec["mel_tau"])
    else:
        for bar, (name, notes, bass_m) in enumerate(chords):
            t0 = bar * bar_len
            pad_f = [(midi_to_freq(m + 12), 0.33) for m in notes[1:]]
            pad_f.append((midi_to_freq(notes[-1] + 12) * 1.003, 0.22))

            if spec["style"] == "ambient":
                # 2 小節単位でパッドを張り替える。鍵盤は 3 か所だけ。
                if bar % 2 == 0:
                    place("pad", t0, bar_len * 2 + 0.8, add_pad, pad_f,
                          spec["pad_amp"], att=spec["pad_att"])
                    place("bass", t0, bar_len * 1.1, add_bass, midi_to_freq(bass_m),
                          spec["bass_amp"])
                if bar in (0, 3, 6):
                    place("keys", t0 + 0.45 * bar_len, 3.6, add_ep,
                          midi_to_freq(notes[-1] + 12), spec["ep_amp"],
                          att=spec["ep_att"], tau=spec["ep_tau"],
                          partials=spec["ep_partials"])
                continue

            # --- beat style (V1 / V2)
            for k, m in enumerate(notes):
                place("keys", t0 + 0.020 * k, 2.6, add_ep, midi_to_freq(m), spec["ep_amp"],
                      att=spec["ep_att"], tau=spec["ep_tau"],
                      partials=spec["ep_partials"], detune=0.0004 * k)
            place("pad", t0, bar_len + 0.25, add_pad, pad_f, spec["pad_amp"],
                  att=spec["pad_att"])
            place("bass", t0, 1.55, add_bass, midi_to_freq(bass_m), spec["bass_amp"])
            if bar % 4 == 3:
                place("bass", t0 + 2 * beat, 0.95, add_bass,
                      midi_to_freq(bass_m + 7), spec["bass_amp"] * 0.5)
            else:
                place("bass", t0 + 2 * beat, 1.10, add_bass,
                      midi_to_freq(bass_m), spec["bass_amp"] * 0.6)

            # ドラムは控えめに。3 拍目までのキメで、4 拍目は抜く。
            if spec["kick"] > 0 and (not breath or bar < bars - 1):
                place("drums", t0, None, add_kick, spec["kick"])
                place("drums", t0 + 2.5 * beat, None, add_kick, spec["kick"] * 0.6)
                place("drums", t0 + 1 * beat, None, add_brush, spec["brush"], rng)
                place("drums", t0 + 3 * beat, None, add_brush, spec["brush"] * 1.1, rng)
                for h in range(8):
                    acc = spec["hat"] if h % 2 == 0 else spec["hat"] * 0.5
                    place("drums", t0 + h * 0.5 * beat, None, add_hat, acc, rng,
                          lo=spec["hat_band"][0], hi=spec["hat_band"][1])

        # 2 音だけのモチーフ（鳴らしすぎない）
        if spec["style"] == "beat":
            place("keys", 1 * bar_len + 3.5 * beat, 2.2, add_ep, midi_to_freq(76),
                  spec["ep_amp"] * 0.35, att=spec["ep_att"], tau=1.8,
                  partials=spec["ep_partials"])
            place("keys", 5 * bar_len + 2.5 * beat, 2.4, add_ep, midi_to_freq(72),
                  spec["ep_amp"] * 0.32, att=spec["ep_att"], tau=1.9,
                  partials=spec["ep_partials"])

    # --- ノイズ層（独立。既定は無音）
    if spec["hiss_db"] is not None:
        add_hiss(L["noise"], 0, DUR + 1.0, spec["hiss_db"], rng)
    if spec["crackle"] > 0:
        add_crackle(L["noise"], 0, DUR, spec["crackle"], rng)
    return L


# ---------------------------------------------------------------- reverb (合成IR)

def make_reverb(send: list[float], rt60: float = 1.3, damp: float = 0.30,
                predelay_ms: float = 12.0) -> list[float]:
    """Schroeder 型（4 コム + 2 オールパス）の合成リバーブ。

    合成 IR を畳み込む代わりに、減衰ノイズ IR と同じ「指数減衰 + 拡散」を
    コム/オールパスの再帰で作る。1 パス 0.3 秒なので 30 秒素材でも実用的。
    （ffmpeg 8.0.1 の afir は入力に関係なく無音を返したため使っていない）
    """
    n = len(send)
    acc = [0.0] * n
    for d in (1116, 1277, 1422, 1557):
        buf = [0.0] * d
        fb = 10.0 ** (-3.0 * d / (SR * rt60))
        idx = 0
        lp = 0.0
        for i in range(n):
            y = buf[idx]
            lp = y * (1.0 - damp) + lp * damp          # 高域から先に減衰
            buf[idx] = send[i] + lp * fb
            idx += 1
            if idx == d:
                idx = 0
            acc[i] += y
    acc = [v * 0.25 for v in acc]
    for d in (556, 441):
        buf = [0.0] * d
        idx = 0
        for i in range(n):
            b = buf[idx]
            y = -acc[i] + b
            buf[idx] = acc[i] + b * 0.5
            idx += 1
            if idx == d:
                idx = 0
            acc[i] = y
    pre = int(predelay_ms * 0.001 * SR)
    if pre > 0:
        acc = [0.0] * pre + acc[: n - pre]
    return acc


# ---------------------------------------------------------------- master

def limiter(buf: list[float], ceiling: float = 0.891, release_ms: float = 140.0,
            lookahead_ms: float = 2.0) -> float:
    """ピークリミッター。利得を掛けるだけなので高調波を作らない（THD=0）。

    戻り値は最大のゲイン低減量（dB, 正の値）。
    """
    from collections import deque

    n = len(buf)
    la = max(1, int(lookahead_ms * 0.001 * SR))
    req = [1.0] * n
    for i in range(n):
        a = abs(buf[i])
        if a > ceiling:
            req[i] = ceiling / a
    # 先読み最小フィルタ: 逆向きに流して [i, i+la] の最小を出す
    rev = req[::-1]
    dq = deque()
    win_min = [1.0] * n
    for i, v in enumerate(rev):
        while dq and rev[dq[-1]] >= v:
            dq.pop()
        dq.append(i)
        while dq[0] <= i - la:
            dq.popleft()
        win_min[i] = rev[dq[0]]
    gain = win_min[::-1]
    # リリース: 戻りは緩やかに（後ろ向きに平滑化）
    a_rel = 1.0 - math.exp(-1.0 / (release_ms * 0.001 * SR))
    gr_min = min(gain) if gain else 1.0
    g = 1.0
    for i in range(n - 1, -1, -1):
        t = gain[i]
        g = t if t < g else g + (t - g) * a_rel
        buf[i] *= g
    return -20.0 * math.log10(gr_min) if gr_min > 0 else 0.0


def soft_clip(buf: list[float], drive: float = 1.15) -> None:
    """tanh サチュレーション（--drive を明示したときだけ使う）。"""
    k = 1.0 / math.tanh(drive)
    for i in range(len(buf)):
        buf[i] = math.tanh(buf[i] * drive) * k


def normalise(buf: list[float], peak_db: float) -> None:
    peak = max((abs(x) for x in buf), default=0.0)
    if peak <= 0.0:
        return
    g = (10 ** (peak_db / 20.0)) / peak
    for i in range(len(buf)):
        buf[i] *= g


def fold_tail(buf: list[float]) -> list[float]:
    """末尾 TAIL を先頭へ折り返す（減衰しきっていない余韻を切らない）。"""
    for i in range(TAIL):
        buf[i] += buf[N + i]
    return buf[:N]


def fade_edges(buf: list[float], ms: float = 1.5) -> None:
    n = int(ms * 0.001 * SR)
    if n * 2 >= len(buf):
        return
    for i in range(n):
        g = i / n
        buf[i] *= g
        buf[-1 - i] *= g


def write_wav(path: str, buf: list[float]) -> None:
    rng = random.Random(5)
    data = array.array("h", bytes(2 * len(buf)))
    for i, x in enumerate(buf):
        v = int(round((x * 32767.0) + rng.uniform(-0.5, 0.5)))   # TPDF ディザ
        data[i] = 32767 if v > 32767 else (-32768 if v < -32768 else v)
    with wave.open(path, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(data.tobytes())


def encode_mp3(wav_path: str, mp3_path: str, bitrate: str = "96k") -> None:
    cmd = ["ffmpeg", "-hide_banner", "-loglevel", "error", "-y",
           "-i", wav_path, "-ac", "1", "-ar", str(SR),
           "-c:a", "libmp3lame", "-b:a", bitrate,
           "-write_xing", "1", "-id3v2_version", "0", mp3_path]
    subprocess.run(cmd, check=True)


# ---------------------------------------------------------------- build

def build_bgm(spec: dict, overrides: dict, out_dir: str, wav_only: bool,
              stems_dir: str | None, breath: bool, tmp: str) -> dict:
    L = render_bgm(spec, breath=breath)
    dry = [0.0] * (N + TAIL)
    for k in ("keys", "pad", "bass", "drums", "noise"):
        layer = L[k]
        for i in range(len(dry)):
            dry[i] += layer[i]

    # リバーブ送り: 鍵盤とパッドだけ
    send = [0.0] * (N + TAIL)
    for i in range(len(send)):
        send[i] = L["keys"][i] * 0.55 + L["pad"][i] * 0.85
    wet = make_reverb(send, spec["rt60"])

    # ウェット量を「送りに対する実測比」で正規化する（IR の正規化に依存しない）
    sw = math.sqrt(sum(v * v for v in send) / max(1, len(send)))
    ww = math.sqrt(sum(v * v for v in wet) / max(1, len(wet)))
    wet_gain = (spec["reverb_wet"] * sw / ww) if ww > 1e-9 else 0.0

    mix = [dry[i] + wet_gain * wet[i] for i in range(len(dry))]

    if spec["wow_pct"] > 0:
        tape_wow(mix, rate_hz=0.55, depth_pct=spec["wow_pct"])

    mix = fold_tail(mix)

    # 帯域を整える（合成 IR の上限と、超低域の濁りを落とす）
    one_pole_lowpass(mix, spec["lowpass"])
    one_pole_lowpass(mix, spec["lowpass"] * 1.2)
    one_pole_highpass(mix, 34.0)
    one_pole_highpass(mix, 34.0)

    # 歪み段: drive を明示したときだけ tanh、既定はリミッター（利得のみ）
    if spec["drive"] and spec["drive"] > 0:
        normalise(mix, -1.0)          # 0 dBFS 超で飽和させない（入力ピークを先に揃える）
        soft_clip(mix, spec["drive"])
        gr = 0.0
        stage = f"tanh(drive={spec['drive']})"
    else:
        rms_now = math.sqrt(sum(v * v for v in mix) / len(mix))
        if rms_now > 1e-9 and spec.get("target_rms"):
            g = 10.0 ** ((spec["target_rms"] - 20.0 * math.log10(rms_now)) / 20.0)
            for i in range(len(mix)):
                mix[i] *= g
        gr = limiter(mix, ceiling=0.82)
        stage = "limiter(ceiling=0.82, att=2ms, rel=140ms)"

    if spec["drive"] and spec["drive"] > 0:
        normalise(mix, spec["peak_db"])
    else:
        peak = max((abs(v) for v in mix), default=0.0)
        if peak > 0.82:                       # 念のため（リミッターをすり抜けた分）
            normalise(mix, -1.7)

    rms = math.sqrt(sum(v * v for v in mix) / len(mix))
    if rms < 10 ** (-40.0 / 20.0):
        raise SystemExit("BGM: 無音に近い（楽器のレンダリングが空）")

    name = f"bgm_{spec['id']}{spec['label']}_30s"
    wav = os.path.join(out_dir, name + ".wav")
    write_wav(wav, mix)
    if not wav_only:
        encode_mp3(wav, os.path.join(out_dir, name + ".mp3"))

    if stems_dir:
        os.makedirs(stems_dir, exist_ok=True)
        for k, layer in L.items():
            write_wav(os.path.join(stems_dir, f"{spec['id']}_{k}.wav"), layer)

    return {"name": name, "stage": stage, "gr_db": round(gr, 2),
            "rms_dbfs": round(20 * math.log10(rms), 2), "wet_gain": round(wet_gain, 3)}


def render_deal() -> list[float]:
    buf = [0.0] * int(0.20 * SR)
    add_ep(buf, 0, 0.18, midi_to_freq(79), 0.30, att=0.004, tau=0.055,
           partials=((1.0, 1.0, 1.0), (2.63, 0.28, 0.4), (5.1, 0.08, 0.2)))
    one_pole_lowpass(buf, 5200.0)
    return buf


def render_draw() -> list[float]:
    buf = [0.0] * int(0.45 * SR)
    add_air(buf, 0, 0.26, 0.16, random.Random(11), 700.0, 2600.0)
    add_bell(buf, int(0.13 * SR), 0.30, midi_to_freq(84), 0.10, att=0.006, tau=0.13)
    one_pole_highpass(buf, 240.0)
    one_pole_lowpass(buf, 7000.0)
    return buf


def render_win() -> list[float]:
    dur = 1.9
    buf = [0.0] * int(dur * SR)
    for k, (m, a, dt) in enumerate([(77, 0.16, 0.00), (81, 0.13, 0.13),
                                    (84, 0.14, 0.26), (88, 0.09, 0.40)]):
        add_bell(buf, int(dt * SR), dur - dt, midi_to_freq(m), a, att=0.008, tau=0.62 - 0.06 * k)
    add_pad(buf, 0, dur, [(midi_to_freq(65), 0.30), (midi_to_freq(72), 0.18)], 0.05, att=0.25)
    one_pole_lowpass(buf, 9000.0)
    one_pole_highpass(buf, 180.0)
    return buf


SFX_JOBS = (
    ("se_play", render_deal, -6.0),
    ("se_draw", render_draw, -6.0),
    ("se_win", render_win, -6.0),
)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=os.path.join(os.path.dirname(__file__), "..", "..", "cache", "audio-proto"))
    ap.add_argument("--variants", default="V1,V2,V3")
    ap.add_argument("--only", choices=("bgm", "se", "all"), default="all")
    ap.add_argument("--hiss", default=None, help="ヒス層の dBFS（'off' で無効）")
    ap.add_argument("--crackle", type=float, default=None, help="クラックルの個/秒")
    ap.add_argument("--drive", type=float, default=None, help="tanh の drive（0 でリミッター）")
    ap.add_argument("--wow", type=float, default=None, help="ワウの深さ（%%, 例 0.0012）")
    ap.add_argument("--lowpass", type=float, default=None)
    ap.add_argument("--peak", type=float, default=None, help="最終ピーク dBFS")
    ap.add_argument("--no-breath", action="store_true", help="終端の息継ぎを入れない")
    ap.add_argument("--stems", default=None)
    ap.add_argument("--wav-only", action="store_true")
    args = ap.parse_args()

    out = os.path.abspath(args.out)
    os.makedirs(out, exist_ok=True)
    breath = not args.no_breath

    tmp = tempfile.mkdtemp(prefix="numeris-audio-")
    try:
        if args.only in ("bgm", "all"):
            for vid in [v.strip() for v in args.variants.split(",") if v.strip()]:
                if vid not in VARIANTS:
                    raise SystemExit(f"unknown variant: {vid}")
                spec = dict(VARIANTS[vid], id=vid)
                if args.hiss is not None:
                    spec["hiss_db"] = None if args.hiss.lower() in ("off", "none") else float(args.hiss)
                if args.crackle is not None:
                    spec["crackle"] = args.crackle
                if args.drive is not None:
                    spec["drive"] = args.drive
                if args.wow is not None:
                    spec["wow_pct"] = args.wow
                if args.lowpass is not None:
                    spec["lowpass"] = args.lowpass
                if args.peak is not None:
                    spec["peak_db"] = args.peak
                info = build_bgm(spec, {}, out, args.wav_only,
                                 os.path.join(args.stems, vid) if args.stems else None, breath, tmp)
                print(f"{info['name']}: 30.000s rms={info['rms_dbfs']} dBFS "
                      f"stage={info['stage']} gr={info['gr_db']}dB wet_gain={info['wet_gain']}")

        if args.only in ("se", "all"):
            for name, fn, peak_db in SFX_JOBS:
                buf = fn()
                limiter(buf, ceiling=0.891)
                normalise(buf, peak_db)
                fade_edges(buf, 2.0)
                wav = os.path.join(out, name + ".wav")
                write_wav(wav, buf)
                if not args.wav_only:
                    encode_mp3(wav, os.path.join(out, name + ".mp3"))
                print(f"{name}: {len(buf)/SR:.3f}s")
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    print("out:", out)
    return 0


if __name__ == "__main__":
    sys.exit(main())
