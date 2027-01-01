/**
 * 音量設定（SFX / BGM）の保存と読み込み。
 *
 * - 既定は SFX 0.6 / BGM 0（BGM は勝手に鳴らさない）
 * - 壊れた値・範囲外・storage 無しでも例外を投げず既定へフォールバック
 */

export type AudioSettings = { sfx: number; bgm: number };

/** BGM を ON にしたときの既定音量（初訪問で大きすぎない 0.3）。 */
export const AUDIO_BGM_ON_LEVEL = 0.3;

/** 既定は BGM オン（0.3）。自動再生ポリシーのため、実際に鳴るのは最初の操作後。 */
export const AUDIO_DEFAULTS: AudioSettings = { sfx: 0.6, bgm: AUDIO_BGM_ON_LEVEL };

export const AUDIO_STORAGE_KEY = "numeris.audio.v1";

function clamp01(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  if (value < 0 || value > 1) return null;
  return value;
}

function safeStorage(storage?: Storage): Storage | null {
  if (storage) return storage;
  try {
    if (typeof localStorage === "undefined") return null;
    return localStorage;
  } catch {
    // プライベートモードなどでアクセス自体が例外になる場合
    return null;
  }
}

export function loadAudioSettings(storage?: Storage): AudioSettings {
  const store = safeStorage(storage);
  if (!store) return { ...AUDIO_DEFAULTS };

  let raw: string | null = null;
  try {
    raw = store.getItem(AUDIO_STORAGE_KEY);
  } catch {
    return { ...AUDIO_DEFAULTS };
  }
  if (raw === null) return { ...AUDIO_DEFAULTS };

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ...AUDIO_DEFAULTS };
  }
  if (typeof parsed !== "object" || parsed === null) return { ...AUDIO_DEFAULTS };

  const record = parsed as Record<string, unknown>;
  const sfx = clamp01(record.sfx);
  const bgm = clamp01(record.bgm);
  return {
    sfx: sfx ?? AUDIO_DEFAULTS.sfx,
    bgm: bgm ?? AUDIO_DEFAULTS.bgm,
  };
}

export function saveAudioSettings(settings: AudioSettings, storage?: Storage): void {
  const store = safeStorage(storage);
  if (!store) return;
  const payload: AudioSettings = {
    sfx: clamp01(settings.sfx) ?? AUDIO_DEFAULTS.sfx,
    bgm: clamp01(settings.bgm) ?? AUDIO_DEFAULTS.bgm,
  };
  try {
    store.setItem(AUDIO_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // 容量超過・書き込み禁止でも落とさない
  }
}
