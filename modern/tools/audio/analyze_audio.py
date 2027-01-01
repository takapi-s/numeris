#!/usr/bin/env python3
"""生成した音の客観指標を測る（耳で聴けない前提の検証）。

- ループ継ぎ目の不連続量 |x[0] - x[N-1]| と、曲中の隣接サンプル差の分布を比べる
- ピーク / RMS / DC オフセット
- 帯域別のエネルギー配分（ローファイらしさの比較用）

使い方: python3 modern/tools/audio/analyze_audio.py <file.wav|file.mp3> [...]
"""

from __future__ import annotations

import array
import math
import os
import subprocess
import sys
import tempfile
import wave

SR = 44100


def load_mono(path: str) -> list[float]:
    src = path
    tmp = None
    if not path.lower().endswith(".wav"):
        fd, tmp = tempfile.mkstemp(suffix=".wav")
        os.close(fd)
        subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y",
                        "-i", path, "-ac", "1", "-ar", str(SR), tmp], check=True)
        src = tmp
    with wave.open(src, "rb") as w:
        ch, sw, sr = w.getnchannels(), w.getsampwidth(), w.getframerate()
        raw = w.readframes(w.getnframes())
    if sw != 2:
        raise SystemExit(f"{path}: 16bit WAV 以外は未対応 (sampwidth={sw})")
    data = array.array("h")
    data.frombytes(raw)
    if ch > 1:
        data = array.array("h", data[::ch])
    out = [v / 32768.0 for v in data]
    if tmp:
        os.unlink(tmp)
    return out


def band_rms(buf: list[float], lo: float, hi: float) -> float:
    """簡易 2 次バンドパス（1 次 HP + 1 次 LP を 2 回）の RMS。厳密な FFT ではない。"""
    def lp(x, fc):
        a = 1.0 - math.exp(-2 * math.pi * fc / SR)
        y = 0.0
        o = []
        for v in x:
            y += a * (v - y)
            o.append(y)
        return o

    def hp(x, fc):
        a = math.exp(-2 * math.pi * fc / SR)
        y = 0.0
        px = x[0] if x else 0.0
        o = []
        for v in x:
            y = a * (y + v - px)
            px = v
            o.append(y)
        return o

    x = buf[::2]                     # 間引いて概算（帯域比を見る目的なので可）
    x = hp(x, max(lo, 1.0))
    x = lp(x, hi)
    x = hp(x, max(lo, 1.0))
    x = lp(x, hi)
    skip = min(SR // 4, len(x) // 8)      # 短い効果音ではアタックだけ避ける
    tail = x[skip:]
    s = sum(v * v for v in tail) / max(1, len(tail))
    return 10 * math.log10(max(s, 1e-20))


def report(path: str) -> None:
    buf = load_mono(path)
    n = len(buf)
    peak = max(abs(v) for v in buf)
    rms = math.sqrt(sum(v * v for v in buf) / n)
    dc = sum(buf) / n

    diffs = sorted(abs(buf[i + 1] - buf[i]) for i in range(n - 1))
    p999 = diffs[int(len(diffs) * 0.999)]
    dmax = diffs[-1]
    seam = abs(buf[0] - buf[-1])

    print(f"\n== {os.path.basename(path)}")
    print(f"  samples={n} dur={n/SR:.4f}s sr={SR} ch=1")
    print(f"  peak={20*math.log10(peak):.2f} dBFS  rms={20*math.log10(rms):.2f} dBFS  crest={20*math.log10(peak/rms):.2f} dB")
    print(f"  dc_offset={dc:+.6f}")
    print(f"  adjacent |diff|: p99.9={p999:.6f} max={dmax:.6f}   seam |x[0]-x[N-1]|={seam:.6f}"
          f"  (seam/p99.9={seam/max(p999,1e-9):.2f}x)")
    bands = [(20, 120), (120, 500), (500, 2000), (2000, 6000), (6000, 16000)]
    parts = [f"{lo}-{hi}Hz {band_rms(buf, lo, hi):.1f}" for lo, hi in bands]
    print("  band RMS dB: " + " | ".join(parts))


if __name__ == "__main__":
    if len(sys.argv) < 2:
        raise SystemExit("usage: analyze_audio.py <audio file> [...]")
    for p in sys.argv[1:]:
        report(p)
