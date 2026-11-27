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
    expect(view.headline).toBe("勝者: Two");
    expect(view.winnerDisplayName).toBe("Two");
    expect(view.isViewerWinner).toBe(false);
    expect(view.detail).toBe("Two の勝ちです。");
  });

  it("marks the viewer as the winner when the winner is the viewer", () => {
    const state = stateFor();
    state.status = "finished";
    state.winnerPlayerId = "p1";

    const view = describeGameResult(state, "p1");

    expect(view.isViewerWinner).toBe(true);
    expect(view.headline).toBe("勝者: One");
    expect(view.detail).toBe("あなたの勝ちです。");
  });

  it("explains a simultaneous finish in the draw detail", () => {
    const state = stateFor();
    state.status = "draw";
    state.winnerPlayerId = null;
    state.drawReason = "simultaneous";

    const view = describeGameResult(state, "p1");

    expect(view.detail).toBe("全員が同時に上がりました。");
  });

  it("explains a deadlock in the draw detail", () => {
    const state = stateFor();
    state.status = "draw";
    state.winnerPlayerId = null;
    state.drawReason = "deadlock";

    const view = describeGameResult(state, "p1");

    expect(view.detail).toBe("山札も捨て札も尽きて、誰もカードを出せなくなりました。");
  });

  it("shows a draw without a winner and disables actions", () => {
    const state = stateFor();
    state.status = "draw";
    state.winnerPlayerId = null;

    const view = describeGameResult(state, "p1");

    expect(view.status).toBe("draw");
    expect(view.statusLabel).toBe("引き分け");
    expect(view.headline).toBe("引き分け");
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
    expect(view.headline).toBe("ゲーム終了");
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
});
