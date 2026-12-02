import { describe, expect, it } from "vitest";
import { Game, makeInitialState } from "./Game";
import type { GameCard } from "./GameState";
import { decideWin } from "./winDecision";

const card = (id: string, color: GameCard["color"] = "red", number = 1): GameCard => ({ id, color, number });

function state(hands: Record<string, GameCard[]>, turnOrder = ["p1", "p2"]) {
  const base = makeInitialState({
    players: turnOrder.map((playerId) => ({ playerId, displayName: playerId })),
    deck: [card("seed-1"), card("seed-2"), card("seed-3")],
  });
  base.hands = hands;
  base.discardPile = [card("top", "red", 1)];
  return base;
}

describe("decideWin（ログ用の判定理由）", () => {
  it("場に出して 0 枚なら played_last_card で勝者", () => {
    const s = state({ p1: [], p2: [card("p2-a", "blue", 5)] });
    const decision = decideWin({ state: s, actorPlayerId: "p1", playedLastCard: true });
    expect(decision.reason).toBe("played_last_card");
    expect(decision.status).toBe("finished");
    expect(decision.winnerPlayerId).toBe("p1");
  });

  it("効果で 0 枚になっただけなら hand_empty_without_play", () => {
    const s = state({ p1: [], p2: [card("p2-a", "blue", 5)] });
    const decision = decideWin({ state: s, actorPlayerId: "p1", playedLastCard: false });
    expect(decision.reason).toBe("hand_empty_without_play");
    expect(decision.status).toBe("playing");
    expect(decision.winnerPlayerId).toBeNull();
  });

  it("hands にキーが無い人は emptyHandedPlayers に入らない", () => {
    const s = state({ p1: [card("p1-a", "red", 2)], p2: [card("p2-a", "blue", 3)] }, ["p1", "p2", "ghost"]);
    const decision = decideWin({ state: s, actorPlayerId: "p1", playedLastCard: false });
    expect(decision.detail.missingHandPlayers).toEqual(["ghost"]);
    expect(decision.detail.emptyHandedPlayers).toEqual([]);
    expect(decision.detail.handCounts.ghost).toBeNull();
    expect(decision.reason).toBe("still_playing");
  });

  it("2 人同時に 0 枚なら simultaneous で引き分け", () => {
    const s = state({ p1: [], p2: [] });
    const decision = decideWin({ state: s, actorPlayerId: "p1", playedLastCard: true });
    expect(decision.reason).toBe("simultaneous");
    expect(decision.status).toBe("draw");
  });

  it("すでに決着済みなら winner_set（再判定しない）", () => {
    const s = state({ p1: [], p2: [] });
    s.status = "finished";
    s.winnerPlayerId = "p2";
    const decision = decideWin({ state: s, actorPlayerId: "p1", playedLastCard: true });
    expect(decision.reason).toBe("winner_set");
    expect(decision.winnerPlayerId).toBe("p2");
  });

  it("Game の実際の判定と一致する（最後の1枚を出したケース）", () => {
    const play = card("last-1", "red", 1);
    const s = state({ p1: [play], p2: [card("p2-a", "blue", 5)] });
    const game = Game.from(s, []);
    game.playCard("p1", "last-1");

    const decision = decideWin({ state: s, actorPlayerId: "p1", playedLastCard: true });
    expect(game.getState().status).toBe("finished");
    expect(decision.status).toBe("finished");
    expect(game.getState().winnerPlayerId).toBe(decision.winnerPlayerId);
  });
});
