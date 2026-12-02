import { describe, expect, it } from "vitest";
import { makeInitialState } from "./Game";
import type { GameCard } from "./GameState";
import { assertNoForbiddenKeys, buildGameLogPayload } from "./gameLog";

const card = (id: string): GameCard => ({ id, color: "red", number: 1 });

function state() {
  const base = makeInitialState({
    players: [
      { playerId: "p1", displayName: "One" },
      { playerId: "p2", displayName: "Two" },
    ],
    deck: [card("a"), card("b"), card("c"), card("d")],
  });
  base.discardPile = [card("top")];
  return base;
}

describe("buildGameLogPayload", () => {
  it("seq / 実行者 / 枚数の前後 / 場のカード / 山札枚数が入る", () => {
    const s = state();
    const payload = buildGameLogPayload({
      seq: 3,
      type: "card_played",
      state: s,
      actorPlayerId: "p1",
      cardId: "a",
      handCountBefore: 7,
    });

    expect(payload.seq).toBe(3);
    expect(payload.actorPlayerId).toBe("p1");
    expect(payload.cardId).toBe("a");
    expect(payload.handCountBefore).toBe(7);
    expect(payload.handCountAfter).toBe(s.hands.p1.length); // 状態から算出
    expect(payload.discardTop).toBe("top");
    expect(payload.deckCount).toBe(s.deck.length);
    expect(payload.turnNumber).toBe(s.turnNumber);
  });

  it("勝敗の理由は decision から補完される", () => {
    const s = state();
    const payload = buildGameLogPayload({
      seq: 9,
      type: "win_declined",
      state: s,
      actorPlayerId: "p1",
      decision: {
        status: "playing",
        winnerPlayerId: null,
        reason: "hand_empty_without_play",
        detail: {
          actorEmptyHand: true,
          playedLastCard: false,
          emptyHandedPlayers: ["p1"],
          missingHandPlayers: [],
          handCounts: { p1: 0, p2: 1 },
          discardTop: "top",
        },
      },
    });

    expect(payload.type).toBe("win_declined");
    expect(payload.reason).toBe("hand_empty_without_play");
  });

  it("actionId（クライアント生成）をそのまま載せる", () => {
    const s = state();
    const payload = buildGameLogPayload({ seq: 1, type: "card_drawn", state: s, actionId: "act-123" });
    expect(payload.actionId).toBe("act-123");
  });

  it("禁止キーを検出する", () => {
    expect(() => assertNoForbiddenKeys({ email: "a@example.com" })).toThrow();
    expect(() => assertNoForbiddenKeys({ seq: 1, actorPlayerId: "p1" })).not.toThrow();
  });
});
