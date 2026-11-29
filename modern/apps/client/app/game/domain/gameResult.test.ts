import { describe, expect, it } from "vitest";
import { makeInitialState } from "./Game";
import type { GameCard, GameState } from "./GameState";
import { describeGameResult } from "./gameResult";

const card = (id: string): GameCard => ({ id, color: "red", number: 1 });

const stateFor = (): GameState =>
  makeInitialState({
    players: [
      { playerId: "p1", displayName: "One" },
      { playerId: "p2", displayName: "Two" },
    ],
    deck: Array.from({ length: 15 }, (_, i) => card(`deal-${i}`)),
  });

describe("describeGameResult", () => {
  it("reports not started when there is no game yet", () => {
    const view = describeGameResult(null, "p1");

    expect(view.status).toBe("not_started");
    expect(view.statusLabel).toBe("未開始");
    expect(view.canAct).toBe(false);
    expect(view.isOver).toBe(false);
    expect(view.headline).toBeNull();
  });

  it("keeps actions enabled while playing", () => {
    const view = describeGameResult(stateFor(), "p1");

    expect(view.status).toBe("playing");
    expect(view.statusLabel).toBe("進行中");
    expect(view.canAct).toBe(true);
    expect(view.isOver).toBe(false);
    expect(view.winnerPlayerId).toBeNull();
    expect(view.headline).toBeNull();
  });

  it("shows the winner name and disables actions when finished", () => {
    const state = stateFor();
    state.status = "finished";
    state.winnerPlayerId = "p2";

    const view = describeGameResult(state, "p1");

    expect(view.status).toBe("finished");
    expect(view.statusLabel).toBe("終了");
    expect(view.canAct).toBe(false);
    expect(view.isOver).toBe(true);
    expect(view.headline).toBe("Two さんの勝ちです");
    expect(view.winnerDisplayName).toBe("Two");
    expect(view.isViewerWinner).toBe(false);
    expect(view.badge).toBe("LOSE");
    expect(view.detail).toContain("手札が0枚になった人が勝ちです");
  });

  it("marks the viewer as the winner when the winner is the viewer", () => {
    const state = stateFor();
    state.status = "finished";
    state.winnerPlayerId = "p1";

    const view = describeGameResult(state, "p1");

    expect(view.isViewerWinner).toBe(true);
    expect(view.headline).toBe("あなたの勝ちです");
    expect(view.badge).toBe("WIN");
  });

  it("explains a simultaneous finish in the draw detail", () => {
    const state = stateFor();
    state.status = "draw";
    state.winnerPlayerId = null;
    state.drawReason = "simultaneous";

    const view = describeGameResult(state, "p1");

    expect(view.headline).toBe("同時上がりで引き分け");
    expect(view.drawReason).toBe("simultaneous");
    expect(view.detail).toContain("同じタイミングで手札0枚");
  });

  it("explains a deadlock in the draw detail", () => {
    const state = stateFor();
    state.status = "draw";
    state.winnerPlayerId = null;
    state.drawReason = "deadlock";

    const view = describeGameResult(state, "p1");

    expect(view.headline).toBe("これ以上進めないため引き分け");
    expect(view.drawReason).toBe("deadlock");
    expect(view.detail).toContain("山札も捨て札も空");
  });

  it("shows a draw without a winner and disables actions", () => {
    const state = stateFor();
    state.status = "draw";
    state.winnerPlayerId = null;

    const view = describeGameResult(state, "p1");

    expect(view.status).toBe("draw");
    expect(view.statusLabel).toBe("引き分け");
    expect(view.badge).toBe("DRAW");
    expect(view.canAct).toBe(false);
    expect(view.isOver).toBe(true);
    expect(view.winnerPlayerId).toBeNull();
    expect(view.winnerDisplayName).toBeNull();
    expect(view.isViewerWinner).toBe(false);
  });

  it("falls back when the winner cannot be resolved to a player", () => {
    const state = stateFor();
    state.status = "finished";
    state.winnerPlayerId = "gone";

    const view = describeGameResult(state, "p1");

    expect(view.winnerPlayerId).toBe("gone");
    expect(view.winnerDisplayName).toBeNull();
    expect(view.isViewerWinner).toBe(false);
    expect(view.headline).toBe("対戦が終了しました");
    expect(view.detail).toBe("勝者を名前で特定できませんでした。");
    expect(view.canAct).toBe(false);
  });

  it("treats a legacy state without status fields as playing", () => {
    const state = stateFor();
    const legacyState = Object.fromEntries(
      Object.entries(state).filter(([key]) => key !== "status" && key !== "winnerPlayerId"),
    ) as unknown as GameState;

    const view = describeGameResult(legacyState, "p1");

    expect(view.status).toBe("playing");
    expect(view.canAct).toBe(true);
    expect(view.isOver).toBe(false);
  });

  it("explains a win caused by the opponent leaving (walkover)", () => {
    const state = stateFor();
    state.status = "finished";
    state.winnerPlayerId = "p2";
    state.finishReason = "player_left";
    state.lastLeft = { playerId: "p1", displayName: "One" };

    const view = describeGameResult(state, "p2");

    expect(view.isViewerWinner).toBe(true);
    expect(view.badge).toBe("WIN");
    expect(view.finishReason).toBe("player_left");
    expect(view.headline).toBe("One さんが退出したため、あなたの勝ちです");
    expect(view.detail).toContain("不戦勝");
  });

  it("keeps the normal finish wording when nobody left", () => {
    const state = stateFor();
    state.status = "finished";
    state.winnerPlayerId = "p2";

    const view = describeGameResult(state, "p1");

    expect(view.finishReason).toBeNull();
    expect(view.headline).toBe("Two さんの勝ちです");
  });
});
