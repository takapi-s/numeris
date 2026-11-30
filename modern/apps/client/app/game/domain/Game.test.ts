import { describe, expect, it } from "vitest";
import type { AbilityDefinition } from "../abilities/AbilityTypes";
import { Game, makeInitialState } from "./Game";
import type { GameCard } from "./GameState";

const firstCard = (state: ReturnType<typeof makeInitialState>, playerId = "p1"): GameCard => {
  const value = state.hands[playerId]?.[0];
  if (!value) throw new Error("Fixture card is missing");
  return value;
};

const card = (id: string, color: GameCard["color"] = "red", number = 1): GameCard => ({
  id,
  color,
  number,
});

const abilities: AbilityDefinition[] = [
  {
    name: "reverse",
    title: "Reverse turn order",
    onPlayEffects: [{ type: "reverseTurnOrder" }],
  },
];

const stateFor = (overrides: Partial<ReturnType<typeof makeInitialState>> = {}) =>
  makeInitialState({
    players: [
      { playerId: "p1", displayName: "One" },
      { playerId: "p2", displayName: "Two" },
      { playerId: "p3", displayName: "Three" },
    ],
    deck: [
      card("deal-1"),
      card("deal-2"),
      card("deal-3"),
      card("deal-4"),
      card("deal-5"),
      card("deal-6"),
      card("deal-7"),
      card("deal-8"),
      card("deal-9"),
      card("deal-10"),
      card("deal-11"),
      card("deal-12"),
      card("deal-13"),
      card("deal-14"),
      card("deal-15"),
      card("deal-16"),
      card("deal-17"),
      card("deal-18"),
      card("deal-19"),
      card("deal-20"),
      card("deal-21"),
      card("top", "red", 1),
    ],
    ...overrides,
  });

describe("Game", () => {
  it("deals seven cards per player and starts in playing status", () => {
    const state = stateFor();

    expect(state.hands.p1).toHaveLength(7);
    expect(state.hands.p2).toHaveLength(7);
    expect(state.hands.p3).toHaveLength(7);
    expect(state.status).toBe("playing");
    expect(state.winnerPlayerId).toBeNull();
  });

  it("moves to the next player after a valid play in forward direction", () => {
    const state = stateFor();
    const game = Game.from(state, []);
    const playable = firstCard(state);
    playable.color = "red";
    playable.number = 1;

    game.playCard("p1", playable.id);

    expect(game.getState().currentTurnPlayerId).toBe("p2");
    expect(game.getState().direction).toBe(1);
  });

  it("uses the reversed direction after a reverse ability", () => {
    const state = stateFor();
    const reverseCard = firstCard(state);
    reverseCard.abilityName = "reverse";
    reverseCard.color = "red";
    reverseCard.number = 1;
    const game = Game.from(state, abilities);

    game.playCard("p1", reverseCard.id);

    expect(game.getState().direction).toBe(-1);
    expect(game.getState().currentTurnPlayerId).toBe("p3");
  });

  it("finishes with the player who reaches zero cards as the winner", () => {
    const state = stateFor();
    const winningCard = card("winning", "red", 1);
    state.hands.p1 = [winningCard];
    const game = Game.from(state, []);

    game.playCard("p1", winningCard.id);

    expect(game.getState().status).toBe("finished");
    expect(game.getState().winnerPlayerId).toBe("p1");
    expect(game.getState().currentTurnPlayerId).toBe("p1");
  });

  it("does not change state after the game has finished", () => {
    const state = stateFor();
    const winningCard = card("winning", "red", 1);
    state.hands.p1 = [winningCard];
    const game = Game.from(state, []);
    game.playCard("p1", winningCard.id);
    const snapshot = structuredClone(game.getState());

    game.playCard("p1", winningCard.id);
    game.draw("p1");
    game.pass("p1");

    expect(game.getState()).toEqual(snapshot);
  });

  it("rejects a card that matches neither the color nor the number", () => {
    const state = stateFor();
    const invalid = firstCard(state);
    invalid.color = "blue";
    invalid.number = 9;
    const game = Game.from(state, []);

    expect(() => game.playCard("p1", invalid.id)).toThrow("Cannot play this card");
  });

  it("skips the turn instead of ending the game when nothing can be drawn", () => {
    const state = stateFor();
    state.deck = [];
    state.discardPile = [];
    const handsBefore = structuredClone(state.hands);
    const game = Game.from(state, []);

    game.draw("p1");

    const next = game.getState();
    expect(next.status).toBe("playing"); // 引き分けにしない
    expect(next.winnerPlayerId).toBeNull();
    expect(next.hands).toEqual(handsBefore); // 引けていない
    expect(next.currentTurnPlayerId).toBe("p2"); // ターンは送られる
  });

  it("keeps playing when only one player cannot draw in a three player game", () => {
    const state = stateFor();
    state.deck = [];
    state.discardPile = [];
    const game = Game.from(state, []);

    game.draw("p1");

    expect(game.getState().status).toBe("playing");
    expect(game.getState().currentTurnPlayerId).toBe("p2");
    // 場が空なので手札は出せる = 詰みではないため、進捗扱いでカウンタは増えない
    expect(game.getState().stalledTurns).toBe(0);
  });

  it("ends as a deadlock draw when nobody can play and nobody can draw", () => {
    const state = stateFor();
    state.deck = [];
    state.discardPile = [];
    // 死神しか持っておらず、山札も捨て札も空 = 完全に詰んだ状態
    for (const pid of ["p1", "p2", "p3"]) {
      state.hands[pid] = [{ ...card(`${pid}-x`, "green", 9), abilityName: "reaper" }];
    }
    const reaperOnly: AbilityDefinition[] = [
      { name: "reaper", title: "死神", canPlayRule: { type: "never" } },
    ];
    const game = Game.from(state, reaperOnly);

    game.pass("p1");
    game.pass("p2");
    expect(game.getState().status).toBe("playing");

    game.pass("p3");

    const next = game.getState();
    expect(next.status).toBe("draw");
    expect(next.drawReason).toBe("deadlock");
    expect(next.winnerPlayerId).toBeNull();
  });

  it("does not deadlock when a strategic pass happens but cards are playable", () => {
    const state = stateFor();
    state.deck = [];
    state.discardPile = [];
    const game = Game.from(state, []);

    game.pass("p1");
    game.pass("p2");
    game.pass("p3");

    const next = game.getState();
    expect(next.status).toBe("playing"); // まだ出せるので終わらない
    expect(next.stalledTurns).toBe(0);
  });

  it("records who passed (and which turn) so the table can announce it", () => {
    const state = stateFor();
    const game = Game.from(state, []);
    expect(game.getState().lastPassed).toBeNull();

    game.pass("p1");

    const next = game.getState();
    expect(next.lastPassed).toEqual({
      playerId: "p1",
      displayName: "One",
      turnNumber: next.turnNumber,
    });

    // 同じ人が続けてパスしても通知を出し直せるよう、識別子（turnNumber）が進む。
    const firstTurn = next.turnNumber;
    game.pass("p2");
    game.pass("p3");
    game.pass("p1");
    expect(game.getState().lastPassed?.playerId).toBe("p1");
    expect(game.getState().lastPassed?.turnNumber).toBeGreaterThan(firstTurn);
  });

  it("does not deadlock while a player is still making progress", () => {
    const state = stateFor();
    state.deck = [];
    state.discardPile = [card("top", "red", 1)];
    const playable = card("p2-play", "red", 3);
    state.hands.p2 = [playable, card("p2-extra", "green", 2)];
    state.hands.p3 = [card("p3-x", "green", 9), card("p3-y", "green", 8)];
    const game = Game.from(state, []);

    game.pass("p1");
    game.playCard("p2", playable.id);

    const next = game.getState();
    expect(next.status).toBe("playing");
    expect(next.stalledTurns).toBe(0);
  });

  it("marks a simultaneous finish as a draw when two players reach zero at once", () => {
    const state = stateFor();
    const winningCard = card("winning", "red", 1);
    state.hands.p1 = [winningCard];
    state.hands.p2 = []; // すでに 0 枚
    state.hands.p3 = [card("p3-x", "green", 9), card("p3-y", "green", 8)];
    const game = Game.from(state, []);

    game.playCard("p1", winningCard.id);

    const next = game.getState();
    expect(next.status).toBe("draw");
    expect(next.drawReason).toBe("simultaneous");
    expect(next.winnerPlayerId).toBeNull();
  });

  it("reshuffles the discard pile into the deck and keeps drawing", () => {
    const state = stateFor();
    state.deck = [];
    state.discardPile = [card("discard-1"), card("discard-2"), card("discard-3")];
    const handBefore = state.hands.p1?.length ?? 0;
    const game = Game.from(state, []);

    game.draw("p1");

    const next = game.getState();
    expect(next.status).toBe("playing");
    expect(next.winnerPlayerId).toBeNull();
    expect(next.hands.p1).toHaveLength(handBefore + 1);
    expect(next.discardPile).toEqual([]);
    expect(next.deck).toHaveLength(2);
    const drawn = next.hands.p1?.at(-1);
    expect(["discard-1", "discard-2", "discard-3"]).toContain(drawn?.id);
  });

  it("does not crown a non-actor whose hand is empty (actor-only winner)", () => {
    const state = stateFor();
    state.hands.p2 = [];
    const playable = firstCard(state);
    playable.color = "red";
    playable.number = 1;
    const game = Game.from(state, []);

    game.playCard("p1", playable.id);

    // 勝者になれるのは「そのプレイで 0 枚になった本人」だけ。
    expect(game.getState().status).toBe("playing");
    expect(game.getState().winnerPlayerId).toBeNull();
  });

  it("normalizes legacy states without status fields", () => {
    const state = stateFor();
    const legacyState = Object.fromEntries(
      Object.entries(state).filter(([key]) => key !== "status" && key !== "winnerPlayerId"),
    ) as unknown as ReturnType<typeof makeInitialState>;
    const game = Game.from(legacyState, []);

    expect(game.getState().status).toBe("playing");
    expect(game.getState().winnerPlayerId).toBeNull();
  });
});

describe("任意ドローの制限", () => {
  it("1 ターンに 1 回だけ引ける", () => {
    const state = stateFor();
    const game = Game.from(state, []);
    const before = state.hands.p1?.length ?? 0;

    game.draw("p1");
    expect(game.getState().hands.p1).toHaveLength(before + 1);
    expect(game.getState().hasDrawnThisTurn).toBe(true);

    expect(() => game.draw("p1")).toThrow("このターンはもう引けません。");
    expect(game.getState().hands.p1).toHaveLength(before + 1);
  });

  it("手番が変わればまた 1 回引ける", () => {
    const state = stateFor();
    // stateFor は配り切って山札が空になるため、引ける枚数を用意する
    state.deck = [card("x1"), card("x2"), card("x3")];
    const game = Game.from(state, []);

    game.draw("p1");
    game.pass("p1"); // p2 へ

    expect(game.getState().hasDrawnThisTurn).toBe(false);
    expect(() => game.draw("p2")).not.toThrow();
    expect(game.getState().hasDrawnThisTurn).toBe(true);
  });

  it("アビリティの強制ドローは制限に数えない", () => {
    const state = stateFor();
    const drawAbility: AbilityDefinition[] = [
      { name: "draw", title: "draw", onPlayEffects: [{ type: "draw", target: "next", n: 1 }] },
    ];
    state.deck = [card("x1"), card("x2"), card("x3")];
    const played = card("played", "red", 1);
    played.abilityName = "draw";
    state.hands.p1 = [played, ...(state.hands.p1 ?? [])];
    const game = Game.from(state, drawAbility);
    const p2Before = state.hands.p2?.length ?? 0;

    game.playCard("p1", played.id); // アビリティで p2 が 1 枚引く

    expect(game.getState().hands.p2).toHaveLength(p2Before + 1);
    expect(game.getState().currentTurnPlayerId).toBe("p2");
    // p2 の任意ドローはまだ使える
    expect(game.getState().hasDrawnThisTurn).toBe(false);
    expect(() => game.draw("p2")).not.toThrow();
    expect(game.getState().hands.p2).toHaveLength(p2Before + 2);
  });

  it("もう一度の手番では任意ドローを引き直せる", () => {
    const state = stateFor();
    state.deck = [card("x1"), card("x2"), card("x3")];
    const extraTurnAbility: AbilityDefinition[] = [
      { name: "extraTurn", title: "もう一度", onPlayEffects: [{ type: "extraTurn" }] },
    ];
    const played = card("played", "red", 1);
    played.abilityName = "extraTurn";
    state.hands.p1 = [played, ...(state.hands.p1 ?? [])];
    const game = Game.from(state, extraTurnAbility);

    game.draw("p1"); // 1 回目の任意ドロー
    expect(game.getState().hasDrawnThisTurn).toBe(true);

    game.playCard("p1", played.id); // もう一度 -> 手番は p1 のまま

    const afterPlay = game.getState();
    expect(afterPlay.currentTurnPlayerId).toBe("p1");
    expect(afterPlay.hasDrawnThisTurn).toBe(false); // 新しい手番として戻る

    expect(() => game.draw("p1")).not.toThrow();
    expect(game.getState().hasDrawnThisTurn).toBe(true);
  });

  it("引けずにターンを飛ばした場合も次のターンは引ける", () => {
    const state = stateFor();
    state.deck = [];
    state.discardPile = [];
    const game = Game.from(state, []);

    game.draw("p1"); // 引けずスキップ

    expect(game.getState().status).toBe("playing");
    expect(game.getState().hasDrawnThisTurn).toBe(false);
    expect(game.getState().currentTurnPlayerId).toBe("p2");
  });
});

describe("勝利判定の防御（hands のキー欠損・途中参加）", () => {
  const playable = card("play-1", "red", 1);

  /** p1 が 2 枚、p2 が 1 枚。場は red 1（p1 の playable が出せる）。 */
  function base() {
    const state = makeInitialState({
      players: [
        { playerId: "p1", displayName: "One" },
        { playerId: "p2", displayName: "Two" },
      ],
      deck: [card("d1"), card("d2"), card("d3"), card("d4"), card("d5"), card("d6")],
    });
    state.hands.p1 = [playable, card("p1-keep", "red", 1)];
    state.hands.p2 = [card("p2-a", "blue", 5)];
    state.discardPile = [card("top", "red", 1)];
    return state;
  }

  it("hands にキーが無いプレイヤーが turnOrder に居ても勝者にならない", () => {
    const state = base();
    state.turnOrder = ["p1", "p2", "ghost"];
    const game = Game.from(state, abilities);

    game.playCard("p1", playable.id);

    expect(game.getState().status).toBe("playing");
    expect(game.getState().winnerPlayerId).toBeNull();
  });

  it("最後の 1 枚を出した本人が勝つ", () => {
    const state = base();
    state.hands.p1 = [playable];
    const game = Game.from(state, abilities);

    game.playCard("p1", playable.id);

    expect(game.getState().status).toBe("finished");
    expect(game.getState().winnerPlayerId).toBe("p1");
  });

  it("同時上がりは引き分け（両者の手札が 0 枚）", () => {
    const state = base();
    state.hands.p1 = [playable];
    state.hands.p2 = [];
    const game = Game.from(state, abilities);

    game.playCard("p1", playable.id);

    expect(game.getState().status).toBe("draw");
    expect(game.getState().winnerPlayerId).toBeNull();
    expect(game.getState().drawReason).toBe("simultaneous");
  });

  it("途中参加（キー欠損）がターン順の先頭でも勝者にならない", () => {
    const state = base();
    state.turnOrder = ["ghost", "p1", "p2"];
    const game = Game.from(state, abilities);

    game.playCard("p1", playable.id);

    expect(game.getState().status).toBe("playing");
    expect(game.getState().winnerPlayerId).toBeNull();
  });

  it("hands のキー欠損を空配列で補完しない（同じ誤判定を作らない）", () => {
    const state = base();
    state.turnOrder = ["p1", "p2", "ghost"];
    const game = Game.from(state, abilities);

    expect("ghost" in game.getState().hands).toBe(false);
    expect("p1" in game.getState().hands).toBe(true);
  });

  it("Game.from で再構築しても status と winner が変わらない", () => {
    const state = base();
    state.hands.p1 = [playable];
    const finished = Game.from(state, abilities);
    finished.playCard("p1", playable.id);
    const snapshot = finished.getState();

    const rebuilt = Game.from(structuredClone(snapshot), abilities).getState();

    expect(rebuilt.status).toBe("finished");
    expect(rebuilt.winnerPlayerId).toBe("p1");
  });
});
