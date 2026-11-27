import { describe, expect, it } from "vitest";
import type { GameCard, GameState } from "./GameState";
import { describeGameTable } from "./gameTableView";

const card = (id: string, color: GameCard["color"] = "red", number = 1): GameCard => ({
  id,
  color,
  number,
});

function state(overrides: Partial<GameState> = {}): GameState {
  return {
    version: 1,
    startedAt: "2026-01-01T00:00:00.000Z",
    players: [
      { playerId: "p1", displayName: "One" },
      { playerId: "p2", displayName: "Two" },
    ],
    turnOrder: ["p1", "p2"],
    currentTurnPlayerId: "p1",
    direction: 1,
    deck: [card("d1"), card("d2")],
    discardPile: [card("top", "green", 7), card("old", "red", 3)],
    hands: { p1: [card("h1")], p2: [card("h2"), card("h3")] },
    appliedTraits: {},
    turnNumber: 3,
    status: "playing",
    winnerPlayerId: null,
    ...overrides,
  };
}

describe("describeGameTable", () => {
  it("returns empty view values when the game has not started", () => {
    const view = describeGameTable(null, "p1");

    expect(view.discardTop).toBeNull();
    expect(view.currentTurnPlayerId).toBeNull();
    expect(view.currentTurnDisplayName).toBeNull();
    expect(view.isViewerTurn).toBe(false);
    expect(view.opponents).toEqual([]);
  });

  it("exposes the top of the discard pile so the player knows what to match", () => {
    const view = describeGameTable(state(), "p1");

    expect(view.discardTop?.id).toBe("top");
    expect(view.discardTop?.color).toBe("green");
    expect(view.discardTop?.number).toBe(7);
    expect(view.discardCount).toBe(2);
    expect(view.deckCount).toBe(2);
  });

  it("resolves the current turn player and whether it is the viewer", () => {
    const mine = describeGameTable(state(), "p1");
    expect(mine.currentTurnDisplayName).toBe("One");
    expect(mine.isViewerTurn).toBe(true);

    const theirs = describeGameTable(state({ currentTurnPlayerId: "p2" }), "p1");
    expect(theirs.currentTurnDisplayName).toBe("Two");
    expect(theirs.isViewerTurn).toBe(false);
  });

  it("lists opponents with their hand sizes and never includes the viewer", () => {
    const view = describeGameTable(state(), "p1");

    expect(view.opponents).toHaveLength(1);
    expect(view.opponents[0]).toEqual({ playerId: "p2", displayName: "Two", handCount: 2 });
  });

  it("falls back to null for a current turn player that is not in the player list", () => {
    const view = describeGameTable(state({ currentTurnPlayerId: "ghost" }), "p1");

    expect(view.currentTurnPlayerId).toBe("ghost");
    expect(view.currentTurnDisplayName).toBeNull();
    expect(view.isViewerTurn).toBe(false);
  });
});
