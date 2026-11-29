#!/usr/bin/env python3
"""numeris: チル系 BGM / 効果音の手続き生成。

依存は Python 標準ライブラリ（wave / math / array / random）と ffmpeg のみ。
numpy / scipy / sox / GPU は使わない。出力は 44.1kHz モノラル。

使い方:
    python3 modern/tools/audio/make_audio.py               # WAV + MP3 を生成
    python3 modern/tools/audio/make_audio.py --wav-only    # WAV だけ（継ぎ目解析用）

出力先の既定は modern/cache/audio-proto/（.gitignore 済み）。
"""

from __future__ import annotations

import argparse
import array
import math
import os
import random
import struct
import subprocess
import sys
import wave

SR = 44100
TWO_PI = 2.0 * math.pi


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


def tape_wow(buf: list[float], rate_hz: float = 0.55, depth_pct: float = 0.003) -> None:
    """テープのワウ・フラッタを可変ディレイで与える（全体に一様に掛ける）。"""
    depth_s = depth_pct / (TWO_PI * rate_hz)
    out = [0.0] * len(buf)
    n = len(buf)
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

def add_ep(buf, start, dur, freq, amp, tau=1.1, att=0.006, partials=None, detune=0.0):
    """ローズ風エレピ。減衰する倍音 + 硬いアタック（タイン）で甘めの音色。"""
    if partials is None:
        partials = ((1.0, 1.0), (2.0, 0.38), (3.0, 0.16), (4.17, 0.05))
    n = int(dur * SR)
    end = min(len(buf), start + n)
    inv_att = 1.0 / att
    f = freq * (1.0 + detune)
    for i in range(start, end):
        t = (i - start) / SR
        env = t * inv_att if t < att else 1.0
        env *= math.exp(-t / tau)
        rem = dur - t
        if rem < 0.07:
            env *= rem / 0.07
        if t > att and env < 1e-5:      # 注意: t=0 は env=0。アタック中は抜けない
            break
        p = TWO_PI * f * t
        v = 0.0
        for mult, g in partials:
            v += g * math.sin(p * mult + 0.6)
        buf[i] += amp * env * v


def add_bass(buf, start, dur, freq, amp):
    """丸いベース。基音 + 弱い 2 倍音、アタック 15ms。"""
    n = int(dur * SR)
    end = min(len(buf), start + n)
    for i in range(start, end):
        t = (i - start) / SR
        env = t / 0.015 if t < 0.015 else 1.0
        env *= 0.55 + 0.45 * math.exp(-t / 0.45)      # 減衰しきらず持続
        rem = dur - t
        if rem < 0.06:
            env *= rem / 0.06
        p = TWO_PI * freq * t
        buf[i] += amp * env * (math.sin(p) + 0.18 * math.sin(p * 2.0))


def add_pad(buf, start, dur, freqs, amp):
    """パッド。3 本のデチューンした正弦で「空気」だけ足す（音量はごく小さい）。"""
    n = int(dur * SR)
    end = min(len(buf), start + n)
    for i in range(start, end):
        t = (i - start) / SR
        env = t / 0.45 if t < 0.45 else 1.0
        rem = dur - t
        if rem < 0.7:
            env *= rem / 0.7
        trem = 1.0 + 0.10 * math.sin(TWO_PI * 0.23 * t)
        v = 0.0
        for f, g in freqs:
            v += g * math.sin(TWO_PI * f * t)
        buf[i] += amp * env * trem * v


def add_kick(buf, start, amp):
    n = int(0.42 * SR)
    end = min(len(buf), start + n)
    ph = 0.0
    for i in range(start, end):
        t = (i - start) / SR
        f = 48.0 + 80.0 * math.exp(-t / 0.035)
        ph += TWO_PI * f / SR
        env = math.exp(-t / 0.16) * (t / 0.004 if t < 0.004 else 1.0)
        buf[i] += amp * env * math.sin(ph)


def add_snare(buf, start, amp, rng):
    n = int(0.16 * SR)
    end = min(len(buf), start + n)
    for i in range(start, end):
        t = (i - start) / SR
        env = math.exp(-t / 0.055)
        noise = rng.uniform(-1.0, 1.0)
        body = math.sin(TWO_PI * 186.0 * t) * 0.5
        buf[i] += amp * env * (0.75 * noise + body)


def add_hat(buf, start, amp, rng):
    n = int(0.055 * SR)
    end = min(len(buf), start + n)
    prev = 0.0
    for i in range(start, end):
        t = (i - start) / SR
        env = math.exp(-t / 0.012)
        x = rng.uniform(-1.0, 1.0)
        hp = x - prev           # 1 次差分で高域寄りに
        prev = x
        buf[i] += amp * env * hp


def add_bell(buf, start, dur, freq, amp, tau=0.55):
    """柔らかいベル（FM）。倍音が非整数なので金属的になりすぎず、芯が残る。"""
    n = int(dur * SR)
    end = min(len(buf), start + n)
    for i in range(start, end):
        t = (i - start) / SR
        env = t / 0.004 if t < 0.004 else 1.0
        env *= math.exp(-t / tau)
        rem = dur - t
        if rem < 0.15:
            env *= rem / 0.15
        mod = 1.15 * math.exp(-t / 0.20) * math.sin(TWO_PI * freq * 1.41 * t)
        buf[i] += amp * env * math.sin(TWO_PI * freq * t + mod)


def add_wood(buf, start, amp, base=330.0):
    """木質のコツッ。2 つの減衰共振 + ごく短いノイズ。"""
    n = int(0.20 * SR)
    end = min(len(buf), start + n)
    rng = random.Random(7)
    for i in range(start, end):
        t = (i - start) / SR
        a = math.exp(-t / 0.045) * math.sin(TWO_PI * base * t)
        b = 0.45 * math.exp(-t / 0.022) * math.sin(TWO_PI * base * 2.63 * t)
        c = 0.20 * math.exp(-t / 0.004) * rng.uniform(-1.0, 1.0)
        buf[i] += amp * (a + b + c)


def add_air(buf, start, dur, amp, rng, f_from=600.0, f_to=2600.0):
    """空気感のスウッシュ。ノイズを帯域だけ残し、上下する音量で包む。"""
    n = int(dur * SR)
    end = min(len(buf), start + n)
    lp = 0.0
    for i in range(start, end):
        t = (i - start) / SR
        u = t / dur
        fc = f_from + (f_to - f_from) * (u ** 0.7)
        a = 1.0 - math.exp(-TWO_PI * fc / SR)
        lp += a * (rng.uniform(-1.0, 1.0) - lp)
        env = math.sin(math.pi * u) ** 1.6
        buf[i] += amp * env * lp


# ---------------------------------------------------------------- pieces

# 8 小節 = 30.000s（64 BPM, 4/4: 1 小節 3.75s）
BPM = 64.0
BAR = 4.0 * 60.0 / BPM            # 3.75
BARS = 8
DUR = BAR * BARS                  # 30.0
N = int(round(DUR * SR))          # 1323000

# (コード名, ボイシング, ベースのルート MIDI)
PROGRESSION = [
    ("Fmaj7",  [53, 57, 60, 64], 41),
    ("Am7",    [57, 60, 64, 67], 45),
    ("Dm7",    [50, 53, 57, 60], 38),
    ("Gm7",    [55, 58, 62, 65], 43),
    ("Fmaj7",  [53, 57, 60, 64], 41),
    ("Am7",    [57, 60, 64, 67], 45),
    ("Bbmaj7", [58, 62, 65, 69], 46),
    ("C7",     [60, 64, 67, 70], 48),
]


def render_bgm() -> list[float]:
    tail = int(2.5 * SR)
    buf = [0.0] * (N + tail)
    rng = random.Random(20261130)

    # --- エレピ（コード）+ ベース + パッド
    for bar, (name, notes, bass) in enumerate(PROGRESSION):
        t0 = bar * BAR
        for k, m in enumerate(notes):
            start = int((t0 + 0.012 * k) * SR)          # 25ms ずつずらして「転がす」
            add_ep(buf, start, 2.9, midi_to_freq(m), 0.175,
                   tau=1.15, att=0.007, detune=0.0004 * k)
        # パッドはコードの上 3 音をオクターブ上で薄く
        pf = [(midi_to_freq(m + 12), 0.33) for m in notes[1:]]
        pf.append((midi_to_freq(notes[-1] + 12) * 1.003, 0.22))
        add_pad(buf, int(t0 * SR), BAR + 0.25, pf, 0.032)

        # ベース: 1 拍目と 3 拍目
        add_bass(buf, int(t0 * SR), 0.95 * BAR, midi_to_freq(bass), 0.245)
        if bar % 4 == 3:
            add_bass(buf, int((t0 + 2 * 60.0 / BPM) * SR), 0.45 * BAR,
                     midi_to_freq(bass + 7), 0.12)
        else:
            add_bass(buf, int((t0 + 2 * 60.0 / BPM) * SR), 0.6 * BAR,
                     midi_to_freq(bass), 0.14)

    # --- 控えめなドラム（8 分ハイハット + 2・4 にスネア + 蹴り）
    beat = 60.0 / BPM
    for bar in range(BARS):
        t0 = bar * BAR
        add_kick(buf, int(t0 * SR), 0.40)
        add_kick(buf, int((t0 + 2.75 * beat) * SR), 0.28)
        add_snare(buf, int((t0 + 1.0 * beat) * SR), 0.085, rng)
        add_snare(buf, int((t0 + 3.0 * beat) * SR), 0.095, rng)
        for h in range(8):
            acc = 0.038 if h % 2 == 0 else 0.018
            if h == 7 and bar % 2 == 1:
                acc *= 0.5                                # 小節末は抜く
            add_hat(buf, int((t0 + h * 0.5 * beat) * SR), acc, rng)

    # --- ごく薄いモチーフ（2 音だけ）
    add_ep(buf, int((1 * BAR + 3.5 * beat) * SR), 2.2, midi_to_freq(76), 0.055, tau=1.6)
    add_ep(buf, int((5 * BAR + 2.5 * beat) * SR), 2.4, midi_to_freq(72), 0.050, tau=1.7)

    # --- テープヒス + 傷ノイズ
    hiss = [rng.uniform(-1.0, 1.0) for _ in range(len(buf))]
    one_pole_lowpass(hiss, 4200.0)
    one_pole_lowpass(hiss, 4200.0)
    one_pole_highpass(hiss, 320.0)
    # ヒスの実効音量を -50dBFS 付近に合わせる
    rms = math.sqrt(sum(x * x for x in hiss[::7]) / len(hiss[::7]))
    g = (10 ** (-50.0 / 20.0)) / max(rms, 1e-9)
    for i in range(len(buf)):
        buf[i] += g * hiss[i]

    # 盤面の傷（ごく小さなインパルス）
    n_crackle = int(DUR * 6)
    for _ in range(n_crackle):
        pos = rng.randrange(0, N - 200)
        amp = rng.uniform(0.002, 0.010)
        for i in range(60):
            buf[pos + i] += amp * math.exp(-i / 8.0) * (1 if rng.random() > 0.5 else -1)

    # --- テープ質感
    tape_wow(buf, rate_hz=0.55, depth_pct=0.003)

    # --- 末尾を先頭へ折り返す（減衰の余韻を切らない = ループの継ぎ目対策）
    for i in range(tail):
        buf[i] += buf[N + i]
    buf = buf[:N]

    # --- 帯域を締める（ローファイ: 高域を落とし、超低域を切る）
    one_pole_lowpass(buf, 5600.0)
    one_pole_lowpass(buf, 6800.0)
    one_pole_highpass(buf, 34.0)
    return buf


def render_deal() -> list[float]:
    buf = [0.0] * int(0.20 * SR)
    add_wood(buf, 0, 0.5, base=392.0)
    one_pole_lowpass(buf, 3500.0)
    return buf


def render_draw() -> list[float]:
    buf = [0.0] * int(0.45 * SR)
    add_air(buf, 0, 0.26, 0.16, random.Random(11), 700.0, 3000.0)
    add_bell(buf, int(0.13 * SR), 0.30, midi_to_freq(84), 0.10, tau=0.13)
    one_pole_highpass(buf, 240.0)
    one_pole_lowpass(buf, 7000.0)
    return buf


def render_win() -> list[float]:
    dur = 1.9
    buf = [0.0] * int(dur * SR)
    for k, (m, a, dt) in enumerate([(77, 0.16, 0.00), (81, 0.13, 0.13), (84, 0.14, 0.26), (88, 0.09, 0.40)]):
        add_bell(buf, int(dt * SR), dur - dt, midi_to_freq(m), a, tau=0.62 - 0.06 * k)
    # 下支えの柔らかいローパスパッド
    add_pad(buf, 0, dur, [(midi_to_freq(65), 0.30), (midi_to_freq(72), 0.18)], 0.05)
    one_pole_lowpass(buf, 9000.0)
    one_pole_highpass(buf, 180.0)
    return buf


# ---------------------------------------------------------------- output

def normalise(buf: list[float], peak_db: float) -> None:
    peak = max((abs(x) for x in buf), default=0.0)
    if peak <= 0.0:
        return
    target = 10 ** (peak_db / 20.0)
    g = target / peak
    for i in range(len(buf)):
        buf[i] *= g


def soft_clip(buf: list[float], drive: float = 1.15) -> None:
    k = 1.0 / math.tanh(drive)
    for i in range(len(buf)):
        buf[i] = math.tanh(buf[i] * drive) * k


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
        d = rng.uniform(-0.5, 0.5)          # TPDF ディザ
        v = int(round((x * 32767.0) + d))
        data[i] = 32767 if v > 32767 else (-32768 if v < -32768 else v)
    with wave.open(path, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(data.tobytes())


def encode_mp3(wav_path: str, mp3_path: str, bitrate: str = "96k") -> None:
    cmd = [
        "ffmpeg", "-hide_banner", "-loglevel", "error", "-y",
        "-i", wav_path,
        "-ac", "1", "-ar", str(SR),
        "-c:a", "libmp3lame", "-b:a", bitrate,
        "-write_xing", "1", "-id3v2_version", "0",
        mp3_path,
    ]
    subprocess.run(cmd, check=True)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=os.path.join(os.path.dirname(__file__), "..", "..", "cache", "audio-proto"))
    ap.add_argument("--wav-only", action="store_true")
    args = ap.parse_args()
    out = os.path.abspath(args.out)
    os.makedirs(out, exist_ok=True)

    jobs = [
        ("bgm_chill_30s", render_bgm, -3.0, True),
        ("se_play", render_deal, -6.0, False),
        ("se_draw", render_draw, -6.0, False),
        ("se_win", render_win, -6.0, False),
    ]
    for name, fn, peak_db, is_music in jobs:
        buf = fn()
        rms = math.sqrt(sum(v * v for v in buf) / max(1, len(buf)))
        if rms < 10 ** (-40.0 / 20.0):
            raise SystemExit(f"{name}: 無音に近い（rms={rms:.6g}）。楽器のレンダリングが空です")
        if is_music:
            soft_clip(buf, 1.15)
        else:
            fade_edges(buf, 2.0)
        normalise(buf, peak_db)
        wav = os.path.join(out, name + ".wav")
        write_wav(wav, buf)
        if not args.wav_only:
            encode_mp3(wav, os.path.join(out, name + ".mp3"))
        print(f"{name}: {len(buf)} samples = {len(buf)/SR:.3f}s")
    print("out:", out)
    return 0


if __name__ == "__main__":
    sys.exit(main())
