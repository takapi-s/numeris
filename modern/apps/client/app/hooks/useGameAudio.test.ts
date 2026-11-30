import { describe, expect, it, vi } from "vitest";
import type { AudioPort } from "../audio/AudioPort";
import type { AudioCueID, GameAudioSnapshot } from "../audio/audioCue";
import type { AudioSettings } from "../audio/audioSettings";
import { BGM_ON_VOLUME, WIN_DUCK_MS, createGameAudioSession } from "./useGameAudio";

const ME = "player-me";
const THEM = "player-them";

function snap(over: Partial<GameAudioSnapshot> = {}): GameAudioSnapshot {
  return {
    selfPlayerId: ME,
    handCount: 7,
    deckCount: 40,
    discardPileId: "card-a",
    turnPlayerId: ME,
    isSelfTurn: true,
    winnerPlayerId: null,
    turnNumber: 1,
    lastEvent: "none",
    ...over,
  };
}

/**
 * 偽の再生ポート。`@testing-library/react` を入れずに、フックの心臓部
 * （`createGameAudioSession`）をそのまま検証する。
 */
function fakePort() {
  return {
    unlock: vi.fn(async () => {}),
    play: vi.fn((_id: AudioCueID) => {}),
    setBgm: vi.fn((_on: boolean) => {}),
    duck: vi.fn((_ms: number) => {}),
    setVolumes: vi.fn((_settings: AudioSettings) => {}),
    dispose: vi.fn(() => {}),
  } satisfies AudioPort;
}

const played = (port: ReturnType<typeof fakePort>) => port.play.mock.calls.map(([id]) => id);

function makeSession(over: { settings?: AudioSettings; enabled?: boolean } = {}) {
  const port = fakePort();
  const onSettingsChange = vi.fn((_settings: AudioSettings) => {});
  const s = createGameAudioSession({
    port,
    settings: over.settings ?? { sfx: 0.6, bgm: 0 },
    enabled: over.enabled,
    onSettingsChange,
  });
  return { port, onSettingsChange, session: s };
}

describe("createGameAudioSession（useGameAudio の心臓部）", () => {
  it("最初の snapshot で deal を 1 回鳴らす", () => {
    const { port, session } = makeSession();
    const cues = session.update(snap());

    expect(cues.map((c) => c.id)).toEqual(["deal"]);
    expect(played(port)).toEqual(["deal"]);
  });

  it("snapshot の変化で play が呼ばれる", () => {
    const { port, session } = makeSession();
    session.update(snap({ handCount: 7 }));
    port.play.mockClear();

    session.update(snap({ handCount: 8 }));

    expect(played(port)).toEqual(["draw"]);
  });

  it("同じ snapshot で再実行しても鳴らない", () => {
    const { port, session } = makeSession();
    const state = snap({ handCount: 6, discardPileId: "card-b", turnNumber: 2, lastEvent: "play" });
    session.update(state);
    port.play.mockClear();

    expect(session.update(state)).toEqual([]);
    expect(session.update(state)).toEqual([]);
    expect(played(port)).toEqual([]);
  });

  it("win のときは duck も 1 回呼ぶ", () => {
    const { port, session } = makeSession();
    session.update(snap({ handCount: 1 }));
    port.play.mockClear();

    session.update(
      snap({ handCount: 0, winnerPlayerId: ME, discardPileId: "card-win", lastEvent: "play" }),
    );

    expect(played(port)).toEqual(["play", "win"]);
    expect(port.duck).toHaveBeenCalledTimes(1);
    expect(port.duck).toHaveBeenCalledWith(WIN_DUCK_MS);
  });

  it("lose のときも duck を 1 回呼ぶ", () => {
    const { port, session } = makeSession();
    session.update(snap());
    port.play.mockClear();

    session.update(snap({ winnerPlayerId: THEM, lastEvent: "play" }));

    expect(played(port)).toContain("lose");
    expect(port.duck).toHaveBeenCalledTimes(1);
  });

  it("勝敗が絡まない音では duck を呼ばない", () => {
    const { port, session } = makeSession();
    session.update(snap({ handCount: 7 }));
    session.update(snap({ handCount: 8 }));

    expect(port.duck).not.toHaveBeenCalled();
  });

  it("bgm 0 → 0.5 で setBgm(true)、0.5 → 0 で setBgm(false)", () => {
    const { port, session } = makeSession({ settings: { sfx: 0.6, bgm: 0 } });

    session.applySettings({ sfx: 0.6, bgm: BGM_ON_VOLUME });
    expect(port.setBgm).toHaveBeenCalledTimes(1);
    expect(port.setBgm).toHaveBeenLastCalledWith(true);
    expect(port.setVolumes).toHaveBeenLastCalledWith({ sfx: 0.6, bgm: 0.5 });

    session.applySettings({ sfx: 0.6, bgm: 0 });
    expect(port.setBgm).toHaveBeenCalledTimes(2);
    expect(port.setBgm).toHaveBeenLastCalledWith(false);
  });

  it("正のまま音量だけ変わるときは setBgm を呼ばない", () => {
    const { port, session } = makeSession({ settings: { sfx: 0.6, bgm: 0.5 } });
    // マウント時の反映で一度だけ ON になる（保存済みの設定を尊重する）。
    session.applySettings({ sfx: 0.6, bgm: 0.5 });
    expect(port.setBgm).toHaveBeenCalledTimes(1);
    port.setBgm.mockClear();

    session.applySettings({ sfx: 0.6, bgm: 0.3 });
    expect(port.setBgm).not.toHaveBeenCalled();
    expect(port.setVolumes).toHaveBeenLastCalledWith({ sfx: 0.6, bgm: 0.3 });
  });

  it("toggleBgm は 0 → 0.5 → 0 で往復し、設定を返す", () => {
    const { port, onSettingsChange, session } = makeSession({ settings: { sfx: 0.6, bgm: 0 } });

    expect(session.toggleBgm()).toEqual({ sfx: 0.6, bgm: BGM_ON_VOLUME });
    expect(port.setBgm).toHaveBeenLastCalledWith(true);
    expect(onSettingsChange).toHaveBeenLastCalledWith({ sfx: 0.6, bgm: BGM_ON_VOLUME });

    expect(session.toggleBgm()).toEqual({ sfx: 0.6, bgm: 0 });
    expect(port.setBgm).toHaveBeenLastCalledWith(false);
    expect(onSettingsChange).toHaveBeenLastCalledWith({ sfx: 0.6, bgm: 0 });
  });

  it("unmount（dispose）で port.dispose を 1 回だけ呼び、以後は鳴らない", () => {
    const { port, session } = makeSession();
    session.update(snap());
    port.play.mockClear();

    session.dispose();
    session.dispose();

    expect(port.dispose).toHaveBeenCalledTimes(1);

    session.update(snap({ handCount: 9 }));
    expect(played(port)).toEqual([]);
  });

  it("unlock は 2 回呼んでも port.unlock は 1 回", async () => {
    const { port, session } = makeSession();
    await session.unlock();
    await session.unlock();

    expect(port.unlock).toHaveBeenCalledTimes(1);
  });

  it("保存済みの bgm が ON なら unlock 後に setBgm(true)", async () => {
    const { port, session } = makeSession({ settings: { sfx: 0.6, bgm: 0.5 } });
    await session.unlock();

    expect(port.setBgm).toHaveBeenCalledTimes(1);
    expect(port.setBgm).toHaveBeenLastCalledWith(true);
  });

  it("enabled=false では鳴らさない", () => {
    const { port, session } = makeSession({ enabled: false });
    session.update(snap());
    session.applySettings({ sfx: 0.6, bgm: 0.5 });

    expect(played(port)).toEqual([]);
    expect(port.setBgm).not.toHaveBeenCalled();

    session.setEnabled(true);
    session.update(snap({ handCount: 8 }));
    expect(played(port)).toEqual(["draw"]);
  });

  it("null の snapshot では何も鳴らさない", () => {
    const { port, session } = makeSession();
    expect(session.update(null)).toEqual([]);
    expect(played(port)).toEqual([]);
  });
});
