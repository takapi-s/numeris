#!/usr/bin/env python3
"""numeris: 効果音 7 種の手続き生成（標準ライブラリ + ffmpeg）。

方針は `docs/audio-plan.md` §11 と第4段の指示に従う:

  - ノイズ層・tanh は使わない（純音の加算合成のみ）。歪み段はピークリミッター相当。
  - 立ち上がり 5ms・終わり 20ms の raised-cosine フェード（クリックノイズ禁止）。
  - 44.1kHz モノラル、MP3 96kbps、ピーク -6dBFS 以下、1 本 30KB 以下。
  - 乱数を使わないので、同じ入力からは常に同じ WAV になる（md5 一致）。

使い方:
    python3 modern/tools/audio/make_sfx.py                 # 既定: apps/client/public/sfx
    python3 modern/tools/audio/make_sfx.py --out /tmp/sfx  # 出力先を変える

出力: se.<id>.mp3（deal / draw / play / ability / win / lose / error）
"""

from __future__ import annotations

import argparse
import math
import os
import struct
import subprocess
import tempfile
import wave

SR = 44100
PEAK = 0.5  # -6.02 dBFS
FADE_IN = 0.005
FADE_OUT = 0.020

HERE = os.path.dirname(os.path.abspath(__file__))
DEFAULT_OUT = os.path.normpath(os.path.join(HERE, "..", "..", "apps", "client", "public", "sfx"))


def silence(seconds: float) -> list[float]:
    return [0.0] * int(round(seconds * SR))


def tone(
    freq: float,
    seconds: float,
    amp: float,
    decay: float = 0.0,
    attack: float = 0.005,
    shape: str = "sine",
) -> list[float]:
    """減衰付きの単音。decay は指数減衰の時定数（秒、0 で減衰なし）。"""
    n = int(round(seconds * SR))
    out = [0.0] * n
    for i in range(n):
        t = i / SR
        env = math.exp(-t / decay) if decay > 0 else 1.0
        if t < attack:
            env *= 0.5 - 0.5 * math.cos(math.pi * t / attack)
        phase = 2.0 * math.pi * freq * t
        if shape == "triangle":
            value = 2.0 / math.pi * math.asin(math.sin(phase))
        else:
            value = math.sin(phase)
        out[i] = amp * env * value
    return out


def sweep(f0: float, f1: float, seconds: float, amp: float, decay: float = 0.0) -> list[float]:
    """周波数が f0 → f1 へ動く短いスイープ（位相を積分して作る）。"""
    n = int(round(seconds * SR))
    out = [0.0] * n
    phase = 0.0
    for i in range(n):
        t = i / SR
        ratio = t / seconds if seconds > 0 else 1.0
        freq = f0 + (f1 - f0) * ratio
        phase += 2.0 * math.pi * freq / SR
        env = math.exp(-t / decay) if decay > 0 else 1.0
        if t < FADE_IN:
            env *= 0.5 - 0.5 * math.cos(math.pi * t / FADE_IN)
        out[i] = amp * env * math.sin(phase)
    return out


def mix(*layers: list[float]) -> list[float]:
    length = max(len(layer) for layer in layers)
    out = [0.0] * length
    for layer in layers:
        for i, value in enumerate(layer):
            out[i] += value
    return out


def pad(layer: list[float], seconds: float) -> list[float]:
    return layer + silence(max(0.0, seconds - len(layer) / SR))


def finalize(buf: list[float], seconds: float) -> list[float]:
    """長さを揃え、フェードをかけ、ピークを -6dBFS に正規化する。"""
    target = int(round(seconds * SR))
    out = buf[:target] + [0.0] * max(0, target - len(buf))
    fade_in = int(FADE_IN * SR)
    fade_out = int(FADE_OUT * SR)
    for i in range(min(fade_in, len(out))):
        out[i] *= 0.5 - 0.5 * math.cos(math.pi * i / fade_in)
    for i in range(min(fade_out, len(out))):
        index = len(out) - 1 - i
        out[index] *= 0.5 - 0.5 * math.cos(math.pi * i / fade_out)
    peak = max((abs(value) for value in out), default=0.0)
    if peak > PEAK and peak > 0:
        gain = PEAK / peak
        out = [value * gain for value in out]
    return out


def build_deal() -> list[float]:
    # 配る時の軽い擦れ。耳に残らない 2 発のごく短いブリップ。
    return finalize(
        mix(
            pad(tone(1750, 0.035, 0.5, decay=0.012), 0.15),
            pad([0.0] * int(0.022 * SR) + tone(1320, 0.030, 0.32, decay=0.010), 0.15),
        ),
        0.15,
    )


def build_draw() -> list[float]:
    # カードを引く: 上昇する短いスイープ。
    return finalize(mix(pad(sweep(520.0, 1180.0, 0.20, 0.62, decay=0.10), 0.20)), 0.20)


def build_play() -> list[float]:
    # カードを置く: 低めの「トン」に芯を足す。
    return finalize(
        mix(
            pad(tone(150, 0.25, 0.55, decay=0.055), 0.25),
            pad(tone(300, 0.22, 0.28, decay=0.040), 0.25),
            pad(tone(920, 0.10, 0.14, decay=0.020), 0.25),
        ),
        0.25,
    )


def build_ability() -> list[float]:
    # 能力発動: C の長三和音＋きらめき。
    return finalize(
        mix(
            pad(tone(523.25, 0.60, 0.30, decay=0.20), 0.60),
            pad(tone(659.25, 0.60, 0.26, decay=0.19), 0.60),
            pad(tone(783.99, 0.60, 0.22, decay=0.18), 0.60),
            pad([0.0] * int(0.06 * SR) + tone(1567.98, 0.42, 0.10, decay=0.14), 0.60),
            pad([0.0] * int(0.12 * SR) + tone(2093.00, 0.30, 0.06, decay=0.10), 0.60),
        ),
        0.60,
    )


def build_win() -> list[float]:
    # 勝利: 上昇アルペジオ（C5 E5 G5 C6）＋余韻。
    notes = [(523.25, 0.00), (659.25, 0.16), (783.99, 0.32), (1046.50, 0.48)]
    layers = []
    for freq, start in notes:
        tail = 1.90 - start
        layers.append(pad([0.0] * int(start * SR) + tone(freq, tail, 0.30, decay=0.55), 1.90))
    return finalize(mix(*layers), 1.90)


def build_lose() -> list[float]:
    # 敗北: 下降する 3 音（A4 F4 D4 = 短三和音）。暗すぎない減衰。
    notes = [(440.00, 0.00), (349.23, 0.22), (293.66, 0.44)]
    layers = []
    for freq, start in notes:
        tail = 1.50 - start
        layers.append(pad([0.0] * int(start * SR) + tone(freq, tail, 0.28, decay=0.60), 1.50))
    layers.append(pad([0.0] * int(0.44 * SR) + tone(146.83, 1.06, 0.18, decay=0.60), 1.50))
    return finalize(mix(*layers), 1.50)


def build_error() -> list[float]:
    # 不可操作: 三角波の低いブザー 2 発（矩形波は使わない）。
    return finalize(
        mix(
            pad(tone(220, 0.09, 0.34, decay=0.16, attack=0.004, shape="triangle"), 0.30),
            pad(
                [0.0] * int(0.15 * SR)
                + tone(220, 0.09, 0.34, decay=0.16, attack=0.004, shape="triangle"),
                0.30,
            ),
        ),
        0.30,
    )


BUILDERS = {
    "deal": build_deal,
    "draw": build_draw,
    "play": build_play,
    "ability": build_ability,
    "win": build_win,
    "lose": build_lose,
    "error": build_error,
}

DURATIONS = {
    "deal": 0.15,
    "draw": 0.20,
    "play": 0.25,
    "ability": 0.60,
    "win": 1.90,
    "lose": 1.50,
    "error": 0.30,
}


def write_wav(path: str, samples: list[float]) -> None:
    with wave.open(path, "wb") as handle:
        handle.setnchannels(1)
        handle.setsampwidth(2)
        handle.setframerate(SR)
        frames = bytearray()
        for value in samples:
            clipped = max(-1.0, min(1.0, value))
            frames += struct.pack("<h", int(round(clipped * 32767)))
        handle.writeframes(bytes(frames))


def encode(wav_path: str, mp3_path: str) -> None:
    subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-loglevel",
            "error",
            "-f",
            "wav",
            "-i",
            wav_path,
            "-ac",
            "1",
            "-ar",
            str(SR),
            "-c:a",
            "libmp3lame",
            "-b:a",
            "96k",
            "-map_metadata",
            "-1",
            "-fflags",
            "+bitexact",
            "-flags:a",
            "+bitexact",
            mp3_path,
        ],
        check=True,
    )


def peak_db(samples: list[float]) -> float:
    peak = max((abs(value) for value in samples), default=0.0)
    return 20.0 * math.log10(peak) if peak > 0 else float("-inf")


def main() -> None:
    parser = argparse.ArgumentParser(description="numeris の効果音 7 種を生成する")
    parser.add_argument("--out", default=DEFAULT_OUT)
    args = parser.parse_args()

    os.makedirs(args.out, exist_ok=True)
    print(f"out: {args.out}")
    print(f"{'id':8} {'sec':>5} {'peak dBFS':>10} {'bytes':>7}  path")

    for cue_id, builder in BUILDERS.items():
        samples = builder()
        expected = int(round(DURATIONS[cue_id] * SR))
        if len(samples) != expected:
            raise SystemExit(f"{cue_id}: 長さが {len(samples)} サンプル（期待 {expected}）")

        with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as handle:
            wav_path = handle.name
        try:
            write_wav(wav_path, samples)
            mp3_path = os.path.join(args.out, f"se.{cue_id}.mp3")
            encode(wav_path, mp3_path)
        finally:
            os.unlink(wav_path)

        size = os.path.getsize(mp3_path)
        db = peak_db(samples)
        if db > -6.0 + 1e-6:
            raise SystemExit(f"{cue_id}: ピークが {db:.2f} dBFS で -6dBFS を超えている")
        if size > 30 * 1024:
            raise SystemExit(f"{cue_id}: {size} バイトで 30KB を超えている")
        print(f"{cue_id:8} {DURATIONS[cue_id]:5.2f} {db:10.2f} {size:7d}  {mp3_path}")


if __name__ == "__main__":
    main()
