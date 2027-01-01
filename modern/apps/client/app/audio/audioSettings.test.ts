import { describe, expect, it } from "vitest";
import {
  AUDIO_DEFAULTS,
  AUDIO_STORAGE_KEY,
  type AudioSettings,
  loadAudioSettings,
  saveAudioSettings,
} from "./audioSettings";

function memoryStorage(initial: Record<string, string> = {}): Storage {
  const map = new Map(Object.entries(initial));
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key: string) => map.get(key) ?? null,
    key: (index: number) => Array.from(map.keys())[index] ?? null,
    removeItem: (key: string) => void map.delete(key),
    setItem: (key: string, value: string) => void map.set(key, value),
  } as Storage;
}

describe("audioSettings", () => {
  it("既定は SFX 0.6 / BGM 0.3（既定オン）", () => {
    expect(AUDIO_DEFAULTS).toEqual({ sfx: 0.6, bgm: 0.3 });
    expect(loadAudioSettings(memoryStorage())).toEqual({ sfx: 0.6, bgm: 0.3 });
  });

  it("保存した値を読み戻せる", () => {
    const storage = memoryStorage();
    saveAudioSettings({ sfx: 0.3, bgm: 0.8 }, storage);
    expect(storage.getItem(AUDIO_STORAGE_KEY)).toBe(JSON.stringify({ sfx: 0.3, bgm: 0.8 }));
    expect(loadAudioSettings(storage)).toEqual({ sfx: 0.3, bgm: 0.8 });
  });

  it("壊れた JSON は既定へフォールバックする", () => {
    expect(loadAudioSettings(memoryStorage({ [AUDIO_STORAGE_KEY]: "{oops" }))).toEqual(
      AUDIO_DEFAULTS,
    );
  });

  it("範囲外・型違いの値は既定へフォールバックする", () => {
    const store = memoryStorage({
      [AUDIO_STORAGE_KEY]: JSON.stringify({ sfx: -1, bgm: 2 }),
    });
    expect(loadAudioSettings(store)).toEqual({ sfx: 0.6, bgm: 0.3 });

    const strings = memoryStorage({
      [AUDIO_STORAGE_KEY]: JSON.stringify({ sfx: "abc", bgm: null }),
    });
    expect(loadAudioSettings(strings)).toEqual({ sfx: 0.6, bgm: 0.3 });
  });

  it("片方だけ壊れていても、もう片方は読める", () => {
    const store = memoryStorage({
      [AUDIO_STORAGE_KEY]: JSON.stringify({ sfx: 0.25, bgm: "loud" }),
    });
    expect(loadAudioSettings(store)).toEqual({ sfx: 0.25, bgm: 0.3 });
  });

  it("storage が無くても例外を投げず既定を返す", () => {
    expect(loadAudioSettings()).toEqual(AUDIO_DEFAULTS);
    expect(() => saveAudioSettings({ sfx: 0.4, bgm: 0.4 })).not.toThrow();
  });

  it("getItem が例外を投げる storage でも既定を返す", () => {
    const broken = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
    } as unknown as Storage;
    expect(loadAudioSettings(broken)).toEqual(AUDIO_DEFAULTS);
    expect(() => saveAudioSettings({ sfx: 0.1, bgm: 0.1 } as AudioSettings, broken)).not.toThrow();
  });
});
