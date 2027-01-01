import { describe, expect, it, vi } from "vitest";
import type { AudioPort } from "./AudioPort";
import { AUDIO_DEFAULTS } from "./audioSettings";
import { BGM_ON_VOLUME, bgmTransition, createAudioProviderController } from "./providerController";

function spyPort() {
  const port = {
    unlock: vi.fn(async () => {}),
    play: vi.fn(),
    setBgm: vi.fn(),
    duck: vi.fn(),
    setVolumes: vi.fn(),
    dispose: vi.fn(),
  } satisfies AudioPort;
  return port;
}

function makeController(initial = { sfx: 0.6, bgm: BGM_ON_VOLUME }) {
  const port = spyPort();
  const persist = vi.fn();
  const controller = createAudioProviderController({ port, initialSettings: initial, persist });
  return { port, persist, controller };
}

describe("bgmTransition", () => {
  it("0 → 正 は start、正 → 0 は stop、それ以外は null", () => {
    expect(bgmTransition(0, 0.5)).toBe("start");
    expect(bgmTransition(0.5, 0)).toBe("stop");
    expect(bgmTransition(0.5, 0.3)).toBeNull();
    expect(bgmTransition(0, 0)).toBeNull();
  });
});

describe("createAudioProviderController", () => {
  it("bgm 0 → 0.3 で setBgm(true) が 1 回だけ", () => {
    const { port, controller } = makeController({ sfx: 0.6, bgm: 0 });
    controller.applySettings({ sfx: 0.6, bgm: BGM_ON_VOLUME });
    expect(port.setBgm).toHaveBeenCalledTimes(1);
    expect(port.setBgm).toHaveBeenLastCalledWith(true);
  });

  it("bgm 0.3 → 0 で setBgm(false) が 1 回だけ", () => {
    const { port, controller } = makeController({ sfx: 0.6, bgm: BGM_ON_VOLUME });
    controller.applySettings({ sfx: 0.6, bgm: BGM_ON_VOLUME });
    expect(port.setBgm).toHaveBeenCalledTimes(1);
    port.setBgm.mockClear();

    controller.applySettings({ sfx: 0.6, bgm: 0 });
    expect(port.setBgm).toHaveBeenCalledTimes(1);
    expect(port.setBgm).toHaveBeenLastCalledWith(false);
  });

  it("同じ設定を何度反映しても setBgm を呼ばない（画面遷移で途切れない根拠）", () => {
    const { port, controller } = makeController({ sfx: 0.6, bgm: BGM_ON_VOLUME });
    controller.applySettings({ sfx: 0.6, bgm: BGM_ON_VOLUME });
    port.setBgm.mockClear();

    // 画面が変わるたびに Provider の effect は走らないが、走ってもこの関数は同じ設定を反映する
    for (let i = 0; i < 5; i += 1) controller.applySettings({ sfx: 0.6, bgm: BGM_ON_VOLUME });

    expect(port.setBgm).not.toHaveBeenCalled();
    expect(port.setVolumes).toHaveBeenCalled();
  });

  it("正のまま音量だけ変わるときは setBgm を呼ばない", () => {
    const { port, controller } = makeController({ sfx: 0.6, bgm: BGM_ON_VOLUME });
    controller.applySettings({ sfx: 0.6, bgm: BGM_ON_VOLUME });
    port.setBgm.mockClear();

    controller.applySettings({ sfx: 0.3, bgm: 0.8 });
    expect(port.setBgm).not.toHaveBeenCalled();
    expect(port.setVolumes).toHaveBeenLastCalledWith({ sfx: 0.3, bgm: 0.8 });
  });

  it("dispose は 2 回呼んでも port.dispose が 1 回だけ", () => {
    const { port, controller } = makeController();
    controller.dispose();
    controller.dispose();
    expect(port.dispose).toHaveBeenCalledTimes(1);
  });

  it("unlock 失敗後に次の操作で再試行する（2 回呼べば port.unlock も 2 回）", async () => {
    const { port, controller } = makeController();
    await controller.unlock();
    await controller.unlock();
    expect(port.unlock).toHaveBeenCalledTimes(2);
    // BGM の開始は 1 回だけ（多重 start しない）
    expect(port.setBgm).toHaveBeenCalledTimes(1);
  });

  it("既定オン（保存値なし）で setBgm(true) が 1 回だけ", () => {
    const { port, controller } = makeController(AUDIO_DEFAULTS);
    controller.applySettings(AUDIO_DEFAULTS);
    expect(port.setBgm).toHaveBeenCalledTimes(1);
    expect(port.setBgm).toHaveBeenLastCalledWith(true);
  });

  it("保存済みの bgm が正なら unlock 後に setBgm(true) を 1 回", async () => {
    const { port, controller } = makeController({ sfx: 0.6, bgm: BGM_ON_VOLUME });
    await controller.unlock();
    expect(port.setBgm).toHaveBeenCalledTimes(1);
    expect(port.setBgm).toHaveBeenLastCalledWith(true);
  });

  it("toggleBgm は 0.3 ⇄ 0 を往復し、設定を保存する", () => {
    const { port, persist, controller } = makeController({ sfx: 0.6, bgm: 0 });

    expect(controller.toggleBgm()).toEqual({ sfx: 0.6, bgm: BGM_ON_VOLUME });
    expect(port.setBgm).toHaveBeenLastCalledWith(true);
    expect(persist).toHaveBeenLastCalledWith({ sfx: 0.6, bgm: BGM_ON_VOLUME });

    expect(controller.toggleBgm()).toEqual({ sfx: 0.6, bgm: 0 });
    expect(port.setBgm).toHaveBeenLastCalledWith(false);
    expect(port.setBgm).toHaveBeenCalledTimes(2);
  });

  it("dispose 後は applySettings しても setBgm を呼ばない", () => {
    const { port, controller } = makeController();
    controller.dispose();
    port.setBgm.mockClear();
    controller.applySettings({ sfx: 0.6, bgm: 0.7 });
    expect(port.setBgm).not.toHaveBeenCalled();
  });
});
