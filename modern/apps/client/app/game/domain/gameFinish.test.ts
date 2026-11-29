import { describe, expect, it } from "vitest";
import { Game, makeInitialState } from "./Game";
import type { GameCard, GameState } from "./GameState";
import { isGameOverState, planFinishStats, planGameFinish, snapshotForFinish } from "./gameFinish";

const card = (id: string): GameCard => ({ id, color: "red", number: 1 });

const stateFor = (): GameState =>
  makeInitialState({
    players: [
      { playerId: "p1", displayName: "One" },
      { playerId: "p2", displayName: "Two" },
    ],
    deck: Array.from({ length: 15 }, (_, i) => card(`deal-${i}`)),
  });

describe("isGameOverState", () => {
  it("is false while playing and for a missing game", () => {
    expect(isGameOverState(null)).toBe(false);
    expect(isGameOverState(stateFor())).toBe(false);
  });

  it("is true for finished and draw", () => {
    const finished = stateFor();
    finished.status = "finished";
    const draw = stateFor();
    draw.status = "draw";

    expect(isGameOverState(finished)).toBe(true);
    expect(isGameOverState(draw)).toBe(true);
  });
});

describe("planGameFinish", () => {
  it("records nothing while the game keeps playing", () => {
    const plan = planGameFinish(stateFor(), stateFor());

    expect(plan).toEqual({ shouldRecordFinish: false, roomStatus: null, payload: null });
  });

  it("records the winner when a play finishes the game", () => {
    const previous = stateFor();
    const next = stateFor();
    next.status = "finished";
    next.winnerPlayerId = "p2";

    const plan = planGameFinish(previous, next);

    expect(plan.shouldRecordFinish).toBe(true);
    expect(plan.roomStatus).toBe("waiting");
    expect(plan.payload).toEqual({
      status: "finished",
      winnerPlayerId: "p2",
      drawReason: null,
      reason: null,
    });
  });

  it("records a leave finish as a walkover (reason: player_left)", () => {
    const previous = stateFor();
    const next = stateFor();
    next.status = "finished";
    next.winnerPlayerId = "p2";
    next.finishReason = "player_left";
    next.lastLeft = { playerId: "p1", displayName: "One" };

    const plan = planGameFinish(previous, next);

    expect(plan.shouldRecordFinish).toBe(true);
    expect(plan.roomStatus).toBe("waiting");
    expect(plan.payload).toEqual({
      status: "finished",
      winnerPlayerId: "p2",
      drawReason: null,
      reason: "player_left",
    });
  });

  it("records a draw with a null winner", () => {
    const previous = stateFor();
    const next = stateFor();
    next.status = "draw";
    next.winnerPlayerId = null;

    const plan = planGameFinish(previous, next);

    expect(plan.shouldRecordFinish).toBe(true);
    expect(plan.roomStatus).toBe("waiting");
    expect(plan.payload).toEqual({
      status: "draw",
      winnerPlayerId: null,
      drawReason: null,
      reason: null,
    });
  });

  it("does not record a second finish when the game was already over", () => {
    const previous = stateFor();
    previous.status = "finished";
    previous.winnerPlayerId = "p1";
    const next = stateFor();
    next.status = "finished";
    next.winnerPlayerId = "p1";

    const plan = planGameFinish(previous, next);

    expect(plan.shouldRecordFinish).toBe(false);
    expect(plan.roomStatus).toBeNull();
    expect(plan.payload).toBeNull();
  });

  it("treats a legacy previous state without status as playing", () => {
    const previous = stateFor();
    const legacyPrevious = Object.fromEntries(
      Object.entries(previous).filter(([key]) => key !== "status" && key !== "winnerPlayerId"),
    ) as unknown as GameState;
    const next = stateFor();
    next.status = "finished";
    next.winnerPlayerId = "p1";

    const plan = planGameFinish(legacyPrevious, next);

    expect(plan.shouldRecordFinish).toBe(true);
    expect(plan.payload).toEqual({
      status: "finished",
      winnerPlayerId: "p1",
      drawReason: null,
      reason: null,
    });
  });
});

describe("snapshotForFinish", () => {
  const nearWin = (): GameState => {
    const state = stateFor();
    state.hands.p1 = [{ id: "win", color: "red", number: 1 }];
    state.discardPile = [{ id: "top", color: "red", number: 5 }];
    state.currentTurnPlayerId = "p1";
    return state;
  };

  it("keeps the pre-play state so a finish applied in place is still detected", () => {
    const state = nearWin();
    const previous = snapshotForFinish(state);
    const game = Game.from(state, []);

    game.playCard("p1", "win");

    expect(previous.status).toBe("playing");
    expect(game.getState().status).toBe("finished");
    expect(planGameFinish(previous, game.getState()).shouldRecordFinish).toBe(true);
  });

  it("would miss the finish without the copy (Game mutates the state object it was given)", () => {
    const state = nearWin();
    const aliased = state;
    const game = Game.from(state, []);

    game.playCard("p1", "win");

    // 写しを取らないと「前」も「後」も finished になり、終了を検出できない。
    expect(aliased.status).toBe("finished");
    expect(planGameFinish(aliased, game.getState()).shouldRecordFinish).toBe(false);
  });
});

describe("planFinishStats", () => {
  it("counts every participant and the winner", () => {
    const next = stateFor();
    next.status = "finished";
    next.winnerPlayerId = "p2";

    expect(planFinishStats(next)).toEqual({
      participantIds: ["p1", "p2"],
      winnerPlayerId: "p2",
    });
  });

  it("keeps the winner empty on a draw so only games_played grows", () => {
    const next = stateFor();
    next.status = "draw";
    next.winnerPlayerId = null;

    const plan = planFinishStats(next);
    expect(plan.participantIds).toEqual(["p1", "p2"]);
    expect(plan.winnerPlayerId).toBeNull();
  });

  it("counts the remaining player on a walkover (player_left)", () => {
    const next = stateFor();
    next.status = "finished";
    next.winnerPlayerId = "p1";
    next.finishReason = "player_left";
    next.lastLeft = { playerId: "p2", displayName: "Two" };

    expect(planFinishStats(next)).toEqual({
      participantIds: ["p1", "p2"],
      winnerPlayerId: "p1",
    });
  });

  it("never counts a winner who is no longer in the game", () => {
    const next = stateFor();
    next.status = "finished";
    next.winnerPlayerId = "gone";

    expect(planFinishStats(next).winnerPlayerId).toBeNull();
  });
});
