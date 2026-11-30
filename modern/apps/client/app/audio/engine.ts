/**
 * Web Audio による `AudioPort` の実装。
 *
 * - `AudioContext` は遅延生成（`unlock()` か最初の `play()` で作る）
 * - `unlock()` は 1 回だけ実効
 * - SFX は 8 同時まで（超えたら最古を止める）、デコード済みバッファはキャッシュ
 * - BGM はループ＋フェード 200ms、`duck()` で一時的に -6dB
 * - 失敗しても例外を投げない（音が出ないだけ）。`console.warn` は 1 回まで
 *
 * `AudioContext` と `fetch` は引数で注入できる（テストは偽実装を使う）。
 */

import type { AudioCueID, AudioPort } from "./AudioPort";
import { AUDIO_DEFAULTS, type AudioSettings } from "./audioSettings";

const SFX_MAX_VOICES = 8;
const FADE_MS = 200;
const DUCK_GAIN_RATIO = 0.5; // ≈ -6dB
const DEFAULT_BASE_PATH = "";

export type GainLike = {
  gain: {
    value: number;
    setValueAtTime(value: number, when: number): void;
    linearRampToValueAtTime(value: number, when: number): void;
    cancelScheduledValues(when: number): void;
  };
  connect(node: unknown): unknown;
  disconnect(): void;
};

export type SourceLike = {
  buffer: unknown;
  loop: boolean;
  connect(node: unknown): unknown;
  start(when?: number): void;
  stop(when?: number): void;
  onended: (() => void) | null;
};

/** `AudioContext` のうち engine が使う部分だけを構造的に表す。 */
export type ContextLike = {
  state: string;
  currentTime: number;
  destination: unknown;
  createGain(): GainLike;
  createBufferSource(): SourceLike;
  decodeAudioData(data: ArrayBuffer): Promise<unknown>;
  resume(): Promise<void>;
  close(): Promise<void>;
};

export type FetchLike = (url: string) => Promise<{
  ok: boolean;
  arrayBuffer(): Promise<ArrayBuffer>;
}>;

export type AudioEngineOptions = {
  /** 既存の `AudioContext`（テスト用）。未指定なら遅延生成する。 */
  ctx?: ContextLike;
  /** 遅延生成に使うファクトリ（テストで呼び出し回数を数える）。 */
  createContext?: () => ContextLike;
  fetchImpl?: FetchLike;
  basePath?: string;
};

export type AudioEngine = AudioPort & {
  /** 現在の `AudioContext`（未生成なら null）。 */
  currentContext(): ContextLike | null;
};

export function sfxPath(id: AudioCueID, basePath = DEFAULT_BASE_PATH): string {
  return `${basePath}/sfx/se.${id}.mp3`;
}

export function bgmPath(basePath = DEFAULT_BASE_PATH): string {
  return `${basePath}/bgm/p3-upbeat-30s.mp3`;
}

export function createAudioEngine(options: AudioEngineOptions = {}): AudioEngine {
  const basePath = options.basePath ?? DEFAULT_BASE_PATH;
  const fetchImpl: FetchLike =
    options.fetchImpl ??
    ((url) => (globalThis.fetch as unknown as FetchLike)(url));

  let ctx: ContextLike | null = options.ctx ?? null;
  let disposed = false;
  let warned = false;
  let unlocked: Promise<void> | null = null;

  let sfxGain: GainLike | null = null;
  let bgmGain: GainLike | null = null;
  let volumes: AudioSettings = { ...AUDIO_DEFAULTS };

  const buffers = new Map<string, unknown>();
  const voices: SourceLike[] = [];
  let bgmSource: SourceLike | null = null;
  let bgmOn = false;
  let duckTimer: ReturnType<typeof setTimeout> | null = null;

  function warnOnce(message: string): void {
    if (warned) return;
    warned = true;
    if (typeof console !== "undefined") console.warn(`[audio] ${message}`);
  }

  function makeContext(): ContextLike | null {
    if (ctx) return ctx;
    try {
      if (options.createContext) {
        ctx = options.createContext();
        return ctx;
      }
      const ctor = (globalThis as unknown as { AudioContext?: new () => ContextLike })
        .AudioContext;
      if (!ctor) return null;
      ctx = new ctor();
      return ctx;
    } catch (error) {
      warnOnce(`AudioContext を作れませんでした: ${String(error)}`);
      return null;
    }
  }

  function ensureGains(context: ContextLike): { sfx: GainLike; bgm: GainLike } {
    if (!sfxGain) {
      sfxGain = context.createGain();
      sfxGain.gain.value = volumes.sfx;
      sfxGain.connect(context.destination);
    }
    if (!bgmGain) {
      bgmGain = context.createGain();
      bgmGain.gain.value = bgmOn ? volumes.bgm : 0;
      bgmGain.connect(context.destination);
    }
    return { sfx: sfxGain, bgm: bgmGain };
  }

  async function load(url: string): Promise<unknown | null> {
    const cached = buffers.get(url);
    if (cached !== undefined) return cached;
    const context = makeContext();
    if (!context) return null;
    try {
      const response = await fetchImpl(url);
      if (!response.ok) {
        warnOnce(`${url} を取得できませんでした（HTTP ${String(response.ok)}）`);
        return null;
      }
      const data = await response.arrayBuffer();
      const decoded = await context.decodeAudioData(data);
      buffers.set(url, decoded);
      return decoded;
    } catch (error) {
      warnOnce(`${url} を読み込めませんでした: ${String(error)}`);
      return null;
    }
  }

  function stopVoice(source: SourceLike): void {
    try {
      source.stop();
    } catch {
      // 停止済みのノードを止めると例外になる実装があるため無視する
    }
  }

  function play(id: AudioCueID): void {
    if (disposed) return;
    const context = makeContext();
    if (!context) return;
    const gains = ensureGains(context);
    const url = sfxPath(id, basePath);

    void load(url).then((buffer) => {
      if (disposed || buffer === null) return;
      const current = ctx;
      if (!current) return;
      try {
        const source = current.createBufferSource();
        source.buffer = buffer;
        source.connect(gains.sfx);
        source.onended = () => {
          const index = voices.indexOf(source);
          if (index >= 0) voices.splice(index, 1);
        };
        voices.push(source);
        while (voices.length > SFX_MAX_VOICES) {
          const oldest = voices.shift();
          if (oldest) stopVoice(oldest);
        }
        source.start();
      } catch (error) {
        warnOnce(`再生できませんでした: ${String(error)}`);
      }
    });
  }

  function fadeTo(gain: GainLike, value: number, context: ContextLike): void {
    const now = context.currentTime;
    const seconds = FADE_MS / 1000;
    try {
      gain.gain.cancelScheduledValues(now);
      gain.gain.setValueAtTime(gain.gain.value, now);
      gain.gain.linearRampToValueAtTime(value, now + seconds);
    } catch {
      gain.gain.value = value;
    }
  }

  function setBgm(on: boolean): void {
    if (disposed) return;
    bgmOn = on;
    const context = makeContext();
    if (!context) return;
    const gains = ensureGains(context);

    if (!on) {
      if (bgmSource) {
        fadeTo(gains.bgm, 0, context);
        const source = bgmSource;
        bgmSource = null;
        setTimeout(() => stopVoice(source), FADE_MS);
      }
      return;
    }

    if (bgmSource) {
      fadeTo(gains.bgm, volumes.bgm, context);
      return;
    }

    const url = bgmPath(basePath);
    void load(url).then((buffer) => {
      if (disposed || buffer === null || !bgmOn) return;
      const current = ctx;
      if (!current) return;
      try {
        const source = current.createBufferSource();
        source.buffer = buffer;
        source.loop = true;
        source.connect(gains.bgm);
        source.onended = null;
        bgmSource = source;
        gains.bgm.gain.value = 0;
        fadeTo(gains.bgm, volumes.bgm, current);
        source.start();
      } catch (error) {
        warnOnce(`BGM を再生できませんでした: ${String(error)}`);
      }
    });
  }

  function duck(durationMs: number): void {
    if (disposed) return;
    const context = ctx;
    if (!context || !bgmGain) return;
    const gain = bgmGain;
    fadeTo(gain, volumes.bgm * DUCK_GAIN_RATIO, context);
    if (duckTimer !== null) clearTimeout(duckTimer);
    duckTimer = setTimeout(() => {
      duckTimer = null;
      if (disposed || !bgmGain) return;
      const current = ctx;
      if (!current) return;
      fadeTo(bgmGain, bgmOn ? volumes.bgm : 0, current);
    }, Math.max(0, durationMs));
  }

  function setVolumes(settings: AudioSettings): void {
    volumes = {
      sfx: clamp01(settings.sfx),
      bgm: clamp01(settings.bgm),
    };
    if (sfxGain) sfxGain.gain.value = volumes.sfx;
    if (bgmGain) bgmGain.gain.value = bgmOn ? volumes.bgm : 0;
  }

  async function unlock(): Promise<void> {
    if (disposed) return;
    if (unlocked) return unlocked;
    const context = makeContext();
    if (!context) return;
    ensureGains(context);
    unlocked = (async () => {
      try {
        if (context.state !== "running") await context.resume();
      } catch (error) {
        warnOnce(`AudioContext を解錠できませんでした: ${String(error)}`);
      }
    })();
    return unlocked;
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    if (duckTimer !== null) {
      clearTimeout(duckTimer);
      duckTimer = null;
    }
    for (const voice of voices.splice(0)) stopVoice(voice);
    if (bgmSource) {
      stopVoice(bgmSource);
      bgmSource = null;
    }
    const current = ctx;
    ctx = null;
    buffers.clear();
    if (current) {
      try {
        void current.close().catch(() => undefined);
      } catch {
        // close できない実装は無視する
      }
    }
  }

  return {
    unlock,
    play,
    setBgm,
    duck,
    setVolumes,
    dispose,
    currentContext: () => ctx,
  };
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value < 0) return 0;
  if (value > 1) return 1;
  return value;
}
