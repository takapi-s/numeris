#!/usr/bin/env python3
"""BGM の「耳障りさ」を数値で切り分ける測定器（耳で聴けない前提の検証）。

analyze_audio.py が帯域配分とループ継ぎ目だけを見るのに対し、こちらは
「ノイズが多いと感じる」原因を処理単位に分解して測る。

  noise_floor            曲中で最も静かな 200ms 区間の RMS（dBFS, DC 除去後）
  hiss_band              その区間の 1–8kHz 成分 RMS（ヒス層の実効レベル）
  hf_ratio               FFT パワーに占める 8kHz 以上の比率（%）
  centroid               パワー重み付きスペクトル重心（Hz）
  dc_offset              平均値
  clip_count             |x| >= 0.999 のサンプル数
  seam_ratio             |x[0]-x[N-1]| / 曲中の隣接サンプル差 p99.9
  thd                    tanh リミッター段の THD（同レベル正弦で測定）

依存は標準ライブラリのみ（numpy / scipy 無し）。FFT は自前の基数 2。

使い方:
    python3 modern/tools/audio/measure.py <file> [...]
    python3 modern/tools/audio/measure.py --thd 1.15 0.7      # drive, 入力ピーク
    python3 modern/tools/audio/measure.py --json <file>       # 機械可読
"""

from __future__ import annotations

import argparse
import array
import cmath
import json
import math
import os
import subprocess
import sys
import tempfile
import wave

SR = 44100
NFFT = 4096
FRAME = 2048          # FFT のホップ
QUIET_MS = 200


# ------------------------------------------------------------------ loading

def decode_mono(path: str, sr: int = SR) -> list[float]:
    """任意形式を 16bit モノラル WAV へ落として読む（-inf を避けるため float 変換は ffmpeg）。"""
    tmp = None
    src = path
    if not path.lower().endswith(".wav"):
        fd, tmp = tempfile.mkstemp(suffix=".wav")
        os.close(fd)
        subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y",
                        "-i", path, "-ac", "1", "-ar", str(sr),
                        "-c:a", "pcm_s16le", tmp], check=True)
        src = tmp
    try:
        with wave.open(src, "rb") as w:
            ch, sw, fs = w.getnchannels(), w.getsampwidth(), w.getframerate()
            raw = w.readframes(w.getnframes())
        if sw != 2:
            raise SystemExit(f"{path}: 16bit 以外は未対応 (sampwidth={sw})")
        if fs != sr:
            raise SystemExit(f"{path}: サンプルレートが {fs}（{sr} を想定）")
        data = array.array("h")
        data.frombytes(raw)
        if ch > 1:
            data = array.array("h", data[::ch])
        return [v / 32768.0 for v in data]
    finally:
        if tmp:
            os.unlink(tmp)


# ------------------------------------------------------------------ FFT

def _fft(a: list[complex]) -> None:
    """in-place 基数 2 FFT。"""
    n = len(a)
    j = 0
    for i in range(1, n):
        bit = n >> 1
        while j & bit:
            j ^= bit
            bit >>= 1
        j |= bit
        if i < j:
            a[i], a[j] = a[j], a[i]
    length = 2
    while length <= n:
        ang = -2.0 * math.pi / length
        wl = complex(math.cos(ang), math.sin(ang))
        half = length >> 1
        for i in range(0, n, length):
            w = 1.0 + 0.0j
            for k in range(i, i + half):
                u = a[k]
                v = a[k + half] * w
                a[k] = u + v
                a[k + half] = u - v
                w *= wl
        length <<= 1


def _hann(n: int) -> list[float]:
    return [0.5 - 0.5 * math.cos(2.0 * math.pi * i / (n - 1)) for i in range(n)]


def _band(lo: float, hi: float) -> range:
    return range(int(lo * NFFT / SR), max(int(lo * NFFT / SR) + 1, int(hi * NFFT / SR) + 1))


def spectrum_stats(buf: list[float]) -> tuple[float, float, dict[str, float]]:
    """Welch 平均で (8kHz 以上のパワー比率 %, 重心 Hz, 帯域別 dB)。"""
    win = _hann(NFFT)
    n = len(buf)
    hop = FRAME
    starts = list(range(0, max(1, n - NFFT), hop)) or [0]
    acc = [0.0] * (NFFT // 2 + 1)
    used = 0
    for s in starts:
        seg = buf[s:s + NFFT]
        if len(seg) < NFFT:
            seg = seg + [0.0] * (NFFT - len(seg))
        a = [complex(seg[i] * win[i], 0.0) for i in range(NFFT)]
        _fft(a)
        for k in range(NFFT // 2 + 1):
            acc[k] += (a[k].real * a[k].real + a[k].imag * a[k].imag)
        used += 1
    if used:
        acc = [v / used for v in acc]

    def psum(lo: float, hi: float) -> float:
        return sum(acc[k] for k in _band(lo, hi))

    total = psum(0.0, SR / 2) or 1e-30
    hf = psum(8000.0, SR / 2) / total * 100.0
    num = sum(k * acc[k] for k in range(NFFT // 2 + 1))
    cen = num / total * (SR / NFFT)
    bands = {}
    for lo, hi, label in ((20, 120, "20-120"), (120, 500, "120-500"),
                          (500, 2000, "500-2k"), (2000, 6000, "2-6k"),
                          (6000, 16000, "6-16k"), (8000, 22050, "8k+")):
        bands[label] = 10.0 * math.log10(max(psum(lo, hi) / total, 1e-30))
    return hf, cen, bands


# ------------------------------------------------------------------ time domain

def rms(x: list[float]) -> float:
    if not x:
        return 0.0
    return math.sqrt(sum(v * v for v in x) / len(x))


def db(x: float) -> float:
    return 20.0 * math.log10(max(x, 1e-12))


def quietest_window(buf: list[float], ms: int = QUIET_MS, hop_ms: int = 25) -> tuple[float, int]:
    """DC 除去後の最小 RMS 窓 (dBFS, 開始サンプル)。"""
    n = len(buf)
    w = int(ms * SR / 1000)
    hop = int(hop_ms * SR / 1000)
    dc = sum(buf) / n
    x = [v - dc for v in buf]
    best, best_at = 1e9, 0
    for s in range(0, max(1, n - w + 1), hop):
        seg = x[s:s + w]
        v = rms(seg)
        if v < best:
            best, best_at = v, s
    return db(best), best_at


def bandpass_rms(x: list[float], lo: float, hi: float) -> float:
    """1 次 HP + 1 次 LP（各 2 回）の簡易帯域 RMS。"""
    a_lp = 1.0 - math.exp(-2.0 * math.pi * hi / SR)
    a_hp = math.exp(-2.0 * math.pi * lo / SR)
    y = [v for v in x]
    for _ in range(2):
        acc = 0.0
        for i in range(len(y)):
            acc += a_lp * (y[i] - acc)
            y[i] = acc
    for _ in range(2):
        acc = 0.0
        px = y[0] if y else 0.0
        for i in range(len(y)):
            v = y[i]
            acc = a_hp * (acc + v - px)
            px = v
            y[i] = acc
    return rms(y)


def hf_sobel_energy(x: list[float]) -> float:
    """簡易ハイパス（1 次差分）の RMS。高域の棘を相対比較する補助指標。"""
    if len(x) < 2:
        return 0.0
    y = [x[i] - x[i - 1] for i in range(1, len(x))]
    return rms(y)


def seam_ratio(buf: list[float]) -> float:
    n = len(buf)
    diffs = sorted(abs(buf[i + 1] - buf[i]) for i in range(n - 1))
    p999 = diffs[int(len(diffs) * 0.999)]
    return abs(buf[0] - buf[-1]) / max(p999, 1e-12)


def highpass4k(x: list[float], fc: float = 3000.0) -> list[float]:
    """2 次相当のハイパス（1 次を 2 回）。高域の棘・クリックを見る。"""
    a = math.exp(-2.0 * math.pi * fc / SR)
    y = [0.0] * len(x)
    px = x[0] if x else 0.0
    acc = 0.0
    for i, v in enumerate(x):
        acc = a * (acc + v - px)
        px = v
        y[i] = acc
    temp = y
    y = [0.0] * len(x)
    px = temp[0] if temp else 0.0
    acc = 0.0
    for i, v in enumerate(temp):
        acc = a * (acc + v - px)
        px = v
        y[i] = acc
    return y


def transient_stats(x: list[float], fc: float = 3000.0) -> tuple[float, float, int]:
    """ハイパス後の (peak dBFS, RMS dBFS, 独立した立ち上がり数)。"""
    hp = highpass4k(x, fc)
    peak = max((abs(v) for v in hp), default=0.0)
    r = rms(hp)
    thr = max(4.0 * r, 10 ** (-52.0 / 20.0))
    events = 0
    last = -10 ** 9
    gap = int(0.03 * SR)
    for i, v in enumerate(hp):
        if abs(v) > thr and i - last > gap:
            events += 1
            last = i
    return db(peak), db(r), events


def spectral_flatness(buf: list[float]) -> float:
    """Wiener エントロピー（0=純音, 1=白色雑音）。"""
    win = _hann(NFFT)
    n = len(buf)
    starts = list(range(0, max(1, n - NFFT), FRAME)) or [0]
    logs, lins = 0.0, 0.0
    cnt = 0
    for s in starts:
        seg = buf[s:s + NFFT]
        if len(seg) < NFFT:
            seg = seg + [0.0] * (NFFT - len(seg))
        a = [complex(seg[i] * win[i], 0.0) for i in range(NFFT)]
        _fft(a)
        for k in range(1, NFFT // 2):
            p = a[k].real * a[k].real + a[k].imag * a[k].imag
            p = max(p, 1e-24)
            logs += math.log(p)
            lins += p
            cnt += 1
    if not cnt:
        return 0.0
    return math.exp(logs / cnt) / max(lins / cnt, 1e-30)


# ------------------------------------------------------------------ THD

def softclip_thd(drive: float, in_peak: float, freq: float = 440.0) -> float:
    """本番と同じ tanh 段に正弦を通し、2〜9 次高調波のパワー比から THD を出す。"""
    k = 1.0 / math.tanh(drive)
    n = 8192
    x = [in_peak * math.sin(2.0 * math.pi * freq * i / SR) for i in range(n)]
    y = [math.tanh(v * drive) * k for v in x]
    win = _hann(n)
    a = [complex(y[i] * win[i], 0.0) for i in range(n)]
    _fft(a)
    mag = [abs(v) for v in a[:n // 2]]

    def peak_at(f: float) -> float:
        c = int(round(f * n / SR))
        return max(mag[max(0, c - 2):c + 3])

    f0 = peak_at(freq)
    harm = [peak_at(freq * h) for h in range(2, 10)]
    thd = math.sqrt(sum(h * h for h in harm)) / max(f0, 1e-30)
    return 100.0 * thd


# ------------------------------------------------------------------ report

def analyze(path: str) -> dict:
    buf = decode_mono(path)
    n = len(buf)
    peak = max((abs(v) for v in buf), default=0.0)
    dc = sum(buf) / n if n else 0.0
    nf, nf_at = quietest_window(buf)
    quiet = buf[nf_at:nf_at + int(QUIET_MS * SR / 1000)]
    hiss = bandpass_rms(quiet, 1000.0, 8000.0)
    hf, cen, bands = spectrum_stats(buf)
    clips = sum(1 for v in buf if abs(v) >= 0.999)
    hp_peak, hp_rms, events = transient_stats(buf)
    return {
        "file": os.path.basename(path),
        "duration_s": round(n / SR, 6),
        "samples": n,
        "sr": SR,
        "size_bytes": os.path.getsize(path),
        "peak_dbfs": round(db(peak), 2),
        "rms_dbfs": round(db(rms(buf)), 2),
        "dc_offset": round(dc, 6),
        "noise_floor_200ms_dbfs": round(nf, 2),
        "noise_floor_at_s": round(nf_at / SR, 3),
        "quiet_1k_8k_dbfs": round(db(hiss), 2),
        "quiet_hf_deriv_dbfs": round(db(hf_sobel_energy(quiet)), 2),
        "hf_ratio_8k_pct": round(hf, 2),
        "centroid_hz": round(cen, 1),
        "clip_count": clips,
        "seam_ratio": round(seam_ratio(buf), 3),
        "flatness": round(spectral_flatness(buf), 6),
        "hp3k_peak_dbfs": round(hp_peak, 2),
        "hp3k_rms_dbfs": round(hp_rms, 2),
        "hp3k_events": events,
        "bands_db": {k: round(v, 1) for k, v in bands.items()},
    }


CRITERIA = [
    ("noise_floor_200ms_dbfs", "<=", -55.0, "ノイズフロア"),
    ("hf_ratio_8k_pct", "<=", 10.0, "8kHz以上の比率%"),
    ("centroid_hz", "<=", 2500.0, "スペクトル重心"),
    ("peak_dbfs", "<=", -1.0, "ピーク"),
    ("seam_ratio", "<=", 0.3, "ループ継ぎ目"),
]


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("files", nargs="*")
    ap.add_argument("--json", action="store_true")
    ap.add_argument("--thd", nargs=2, type=float, metavar=("DRIVE", "IN_PEAK"))
    args = ap.parse_args()

    if args.thd:
        drive, in_peak = args.thd
        print(f"tanh drive={drive} in_peak={in_peak}: THD={softclip_thd(drive, in_peak):.2f}%")
        return 0

    if not args.files:
        raise SystemExit("usage: measure.py <file> [...] | --thd DRIVE IN_PEAK")

    out = []
    for p in args.files:
        r = analyze(p)
        out.append(r)
        if not args.json:
            print(f"\n== {r['file']}")
            print(f"  dur={r['duration_s']:.3f}s sr={r['sr']} size={r['size_bytes']}B")
            print(f"  peak={r['peak_dbfs']:.2f} dBFS  rms={r['rms_dbfs']:.2f}  crest={r['peak_dbfs']-r['rms_dbfs']:.1f} dB")
            print(f"  dc={r['dc_offset']:+.6f}  clips={r['clip_count']}")
            print(f"  noise_floor(200ms)={r['noise_floor_200ms_dbfs']:.2f} dBFS @ {r['noise_floor_at_s']:.2f}s")
            print(f"  quiet-band 1-8k={r['quiet_1k_8k_dbfs']:.2f} dBFS  (差分={r['quiet_hf_deriv_dbfs']:.2f})")
            print(f"  hf>8k={r['hf_ratio_8k_pct']:.2f}%  centroid={r['centroid_hz']:.0f} Hz")
            print(f"  flatness={r['flatness']:.5f}  hp3k peak={r['hp3k_peak_dbfs']:.1f} rms={r['hp3k_rms_dbfs']:.1f}"
                  f"  events={r['hp3k_events']} ({r['hp3k_events']/max(r['duration_s'],1e-9):.1f}/s)")
            print(f"  seam={r['seam_ratio']:.3f}x")
            print("  bands dB: " + " | ".join(f"{k} {v:+.1f}" for k, v in r["bands_db"].items()))
            fails = []
            for key, op, limit, label in CRITERIA:
                v = r[key]
                ok = v <= limit if op == "<=" else v >= limit
                fails.append(f"{label}={'OK' if ok else 'NG'}({v})")
            print("  gate: " + " ".join(fails))
    if args.json:
        print(json.dumps(out, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
