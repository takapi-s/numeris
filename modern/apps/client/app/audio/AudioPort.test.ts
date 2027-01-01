import { describe, expect, it } from "vitest";
import { createNullAudioPort } from "./AudioPort";

describe("createNullAudioPort", () => {
  it("どのメソッドを呼んでも落ちない", () => {
    const port = createNullAudioPort();
    expect(() => {
      port.play("draw");
      port.play("ability");
      port.setBgm(true);
      port.setBgm(false);
      port.duck(200);
      port.setVolumes({ sfx: 0.6, bgm: 0 });
      port.dispose();
      port.dispose();
    }).not.toThrow();
  });

  it("unlock は解決する Promise を返す", async () => {
    await expect(createNullAudioPort().unlock()).resolves.toBeUndefined();
  });

  it("dispose 後も呼び出しを受け付ける（何もしない）", () => {
    const port = createNullAudioPort();
    port.dispose();
    expect(() => port.play("error")).not.toThrow();
  });

  it("毎回新しいインスタンスを返す", () => {
    expect(createNullAudioPort()).not.toBe(createNullAudioPort());
  });
});
