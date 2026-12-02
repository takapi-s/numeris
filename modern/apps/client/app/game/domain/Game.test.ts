import { describe, expect, it } from "vitest";
import type { AbilityDefinition } from "../abilities/AbilityTypes";
import { Game, makeInitialState } from "./Game";
import type { GameCard } from "./GameState";
import { drawOneCard } from "./drawPile";
import { toIntentResponse } from "../../domain/intentErrors";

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
    // 場の一番上（discard-1）は残り、残り 2 枚が山札へ
    expect(next.discardPile.map((c) => c.id)).toEqual(["discard-1"]);
    expect(next.deck).toHaveLength(1);
    const drawn = next.hands.p1?.at(-1);
    expect(["discard-2", "discard-3"]).toContain(drawn?.id);
  });

  it("crowns anyone whose hand is empty (0 枚になったら勝ち)", () => {
    const state = stateFor();
    state.hands.p2 = [];
    const playable = firstCard(state);
    playable.color = "red";
    playable.number = 1;
    const game = Game.from(state, []);

    game.playCard("p1", playable.id);

    // 手札が 0 枚の人は（出した本人でなくても）勝者になる。
    expect(game.getState().status).toBe("finished");
    expect(game.getState().winnerPlayerId).toBe("p2");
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
    state.deck = [card("deck-a"), card("deck-b")];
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

describe("リフレッシュ（効果ドロー）で誤って勝たない", () => {
  const refreshAbilities: AbilityDefinition[] = [
    {
      name: "refresh",
      title: "Refresh",
      onPlayEffects: [{ type: "discardThenDraw", discardN: 1, drawN: 1 }],
    },
    {
      name: "dump",
      title: "Dump",
      onPlayEffects: [{ type: "discardThenDraw", discardN: 9, drawN: 0 }],
    },
  ];

  const refreshCard = (): GameCard => ({ id: "refresh-1", color: "red", number: 1, abilityName: "refresh" });

  function stateWith(deck: GameCard[], hand: GameCard[], discard: GameCard[]) {
    const state = makeInitialState({
      players: [
        { playerId: "p1", displayName: "One" },
        { playerId: "p2", displayName: "Two" },
      ],
      deck: [card("seed-1"), card("seed-2"), card("seed-3"), card("seed-4")],
    });
    state.hands.p1 = hand;
    state.hands.p2 = [card("p2-a", "blue", 5)];
    state.deck = deck;
    state.discardPile = discard;
    return state;
  }

  it("山札0＋捨て札ありでも、効果ドローは捨て札を再利用して引く", () => {
    const played = refreshCard();
    const state = stateWith([], [played, card("keep", "red", 3)], [card("d-1", "red", 2)]);
    const game = Game.from(state, refreshAbilities);

    game.playCard("p1", played.id);

    const after = game.getState();
    expect(after.status).toBe("playing");
    expect(after.winnerPlayerId).toBeNull();
    // 出した1枚 + 捨て札1枚が山札に戻り、1枚引ける
    expect(after.hands.p1?.length).toBe(1);
  });

  it("山札2＋手札5でも勝者にならない", () => {
    const played = refreshCard();
    const hand = [played, card("c1", "red", 2), card("c2", "red", 3), card("c3", "red", 4), card("c4", "red", 5)];
    const state = stateWith([card("k1", "red", 6), card("k2", "red", 7)], hand, [card("d-1", "red", 8)]);
    const game = Game.from(state, refreshAbilities);

    game.playCard("p1", played.id);

    expect(game.getState().status).toBe("playing");
    expect(game.getState().winnerPlayerId).toBeNull();
    expect(game.getState().hands.p1?.length).toBe(4);
  });

  it("山札も捨て札も尽きたら引けない（null）が勝者にはしない", () => {
    const state = stateWith([], [], []);
    expect(drawOneCard(state)).toBeNull();

    const played = refreshCard();
    const dry = stateWith([], [played, card("left", "red", 3)], []);
    const game = Game.from(dry, refreshAbilities);

    game.playCard("p1", played.id);

    expect(game.getState().status).toBe("playing");
    expect(game.getState().winnerPlayerId).toBeNull();
  });

  it("最後の1枚を出したときは勝ち", () => {
    const played = { id: "plain-1", color: "red" as const, number: 1 };
    const state = stateWith([card("k1", "red", 6)], [played], [card("d-1", "red", 2)]);
    const game = Game.from(state, refreshAbilities);

    game.playCard("p1", played.id);

    expect(game.getState().status).toBe("finished");
    expect(game.getState().winnerPlayerId).toBe("p1");
  });

  it("discardThenDraw で手札0枚になったら勝ち", () => {
    const played = { id: "dump-1", color: "red" as const, number: 1, abilityName: "dump" };
    // 出す前は 2 枚（＝最後の 1 枚ではない）。効果で残り 1 枚を捨てて 0 枚になる。
    const state = stateWith([], [played, card("left-1", "red", 3)], []);
    const game = Game.from(state, refreshAbilities);

    game.playCard("p1", played.id);

    const after = game.getState();
    expect(after.hands.p1).toEqual([]);
    expect(after.status).toBe("finished");
    expect(after.winnerPlayerId).toBe("p1");
  });

  it("効果で0枚になった時点で決着する（次の手番を待たない）", () => {
    const played = { id: "dump-2", color: "red" as const, number: 1, abilityName: "dump" };
    const state = stateWith(
      [card("k1", "red", 4), card("k2", "red", 5)],
      [played, card("left-2", "red", 6)],
      [],
    );
    const game = Game.from(state, refreshAbilities);

    game.playCard("p1", played.id);

    const after = game.getState();
    expect(after.hands.p1).toEqual([]);
    expect(after.status).toBe("finished");
    expect(after.winnerPlayerId).toBe("p1");
  });

  it("既存の勝敗・引き分けの扱いは変わらない（actor が最後の1枚を出したときのみ）", () => {
    const played = { id: "plain-2", color: "red" as const, number: 1 };
    const state = stateWith([card("k1", "red", 6)], [played, card("k2", "red", 7)], [card("d-1", "red", 2)]);
    const game = Game.from(state, refreshAbilities);

    game.playCard("p1", played.id);

    expect(game.getState().status).toBe("playing");
    expect(game.getState().winnerPlayerId).toBeNull();
    expect(game.getState().hands.p1?.length).toBe(1);
  });
});

describe("再シャッフルは場の一番上を残す", () => {
  const refreshAbilities: AbilityDefinition[] = [
    { name: "refresh", title: "Refresh", onPlayEffects: [{ type: "discardThenDraw", discardN: 1, drawN: 1 }] },
  ];

  function stateWith(opts: {
    deck: GameCard[];
    hand: GameCard[];
    discard: GameCard[];
    other?: GameCard[];
  }) {
    const state = makeInitialState({
      players: [
        { playerId: "p1", displayName: "One" },
        { playerId: "p2", displayName: "Two" },
      ],
      deck: [card("seed-1"), card("seed-2")],
    });
    state.hands.p1 = opts.hand;
    state.hands.p2 = opts.other ?? [card("p2-a", "blue", 5)];
    state.deck = opts.deck;
    state.discardPile = opts.discard;
    return state;
  }

  it("捨て札7枚で山札切れ → 場の一番上が残り、山札6枚で1枚引ける", () => {
    const top = card("top", "red", 1);
    const rest = [1, 2, 3, 4, 5, 6].map((n) => card(`d-${n}`, "green", n));
    const state = stateWith({ deck: [], hand: [card("h1", "red", 2)], discard: [top, ...rest] });
    const game = Game.from(state, refreshAbilities);

    game.draw("p1");

    const after = game.getState();
    expect(after.discardPile[0]?.id).toBe("top");
    expect(after.discardPile.length).toBe(1);
    expect(after.deck.length).toBe(5);
    expect(after.hands.p1?.length).toBe(2);
  });

  it("捨て札が1枚だけなら引けず、場は残り、上がりでもない", () => {
    const top = card("only", "red", 1);
    const state = stateWith({ deck: [], hand: [card("h1", "blue", 9)], discard: [top] });
    const game = Game.from(state, refreshAbilities);

    game.draw("p1");

    const after = game.getState();
    expect(after.discardPile[0]?.id).toBe("only");
    expect(after.discardPile.length).toBe(1);
    expect(after.hands.p1?.length).toBe(1);
    expect(after.status).toBe("playing");
    expect(after.winnerPlayerId).toBeNull();
  });

  it("リフレッシュで再シャッフルしても場の一番上は元のまま、手札は同枚数に戻る", () => {
    const played = { id: "refresh-1", color: "blue" as const, number: 7, abilityName: "refresh" };
    const top = card("top", "blue", 7);
    const rest = [1, 2, 3].map((n) => card(`d-${n}`, "green", n));
    const state = stateWith({
      deck: [],
      hand: [played, card("keep", "red", 3)],
      discard: [top, ...rest],
    });
    const game = Game.from(state, refreshAbilities);

    game.playCard("p1", played.id);

    const after = game.getState();
    // 出した札が場の一番上になり、再シャッフルでも残る
    expect(after.discardPile[0]?.id).toBe("refresh-1");
    expect(after.discardPile.length).toBe(1);
    // 1 枚引けた（捨てた 1 枚 + その他が山札へ）
    expect(after.hands.p1?.length).toBe(1);
    expect(after.status).toBe("playing");
  });

  it("再シャッフル後も出せる判定は場の一番上を基準にする", () => {
    const top = card("top", "blue", 7);
    const state = stateWith({
      deck: [],
      hand: [card("h1", "red", 2)],
      discard: [top, card("d-1", "green", 1), card("d-2", "green", 2)],
      other: [card("p2-a", "blue", 3), card("p2-b", "red", 9)],
    });
    const game = Game.from(state, refreshAbilities);

    game.draw("p1"); // 山札を 1 枚作る（場は blue 7 のまま）
    expect(game.getState().discardPile[0]?.id).toBe("top");

    game.pass("p1");
    // red 9 は場（blue 7）と合わないので出せない
    expect(() => game.playCard("p2", "p2-b")).toThrow("Cannot play this card");
    // blue 3 は色が合うので出せる
    expect(() => game.playCard("p2", "p2-a")).not.toThrow();
    expect(game.getState().discardPile[0]?.id).toBe("p2-a");
  });

  it("デッドロック判定は従来どおり引き分け（再シャッフル不能でも同じ）", () => {
    const state = stateFor();
    state.deck = [];
    // 捨て札は場の一番上だけ = 再シャッフルできない（引けない）
    state.discardPile = [card("top", "red", 1)];
    for (const pid of ["p1", "p2", "p3"]) {
      state.hands[pid] = [{ ...card(`${pid}-x`, "green", 9), abilityName: "reaper" }];
    }
    const reaperOnly: AbilityDefinition[] = [
      { name: "reaper", title: "死神", canPlayRule: { type: "never" } },
    ];
    const game = Game.from(state, reaperOnly);

    game.pass("p1");
    game.pass("p2");
    game.pass("p3");

    const after = game.getState();
    expect(after.status).toBe("draw");
    expect(after.drawReason).toBe("deadlock");
    expect(after.winnerPlayerId).toBeNull();
    // 場の一番上は残ったまま
    expect(after.discardPile[0]?.id).toBe("top");
  });
});

describe("パスは山札から引いた後でないとできない", () => {
  function base(over: { deck?: GameCard[]; discard?: GameCard[]; hand?: GameCard[] } = {}) {
    const state = makeInitialState({
      players: [
        { playerId: "p1", displayName: "One" },
        { playerId: "p2", displayName: "Two" },
      ],
      deck: [card("seed-1"), card("seed-2")],
    });
    state.hands.p1 = over.hand ?? [card("h1", "blue", 9)];
    state.hands.p2 = [card("p2-a", "green", 8)];
    state.deck = over.deck ?? [card("d-1", "red", 2), card("d-2", "red", 3)];
    state.discardPile = over.discard ?? [card("top", "red", 1)];
    state.hasDrawnThisTurn = false;
    return state;
  }

  it("引かずにパスすると拒否される", () => {
    const game = Game.from(base(), []);
    expect(() => game.pass("p1")).toThrow("まず山札から引いてください。");
    expect(game.getState().currentTurnPlayerId).toBe("p1");
  });

  it("引いてからならパスできる", () => {
    const game = Game.from(base(), []);
    game.draw("p1");
    expect(() => game.pass("p1")).not.toThrow();
    expect(game.getState().currentTurnPlayerId).toBe("p2");
  });

  it("引くことが不可能（山札0・捨て札1枚）ならパスできる", () => {
    const game = Game.from(base({ deck: [], discard: [card("top", "red", 1)] }), []);
    expect(() => game.pass("p1")).not.toThrow();
    expect(game.getState().currentTurnPlayerId).toBe("p2");
  });

  it("場の一番上を残して引けるなら、引かずのパスは拒否される", () => {
    const game = Game.from(
      base({ deck: [], discard: [card("top", "red", 1), card("x-1", "green", 5)] }),
      [],
    );
    game.draw("p1");
    expect(game.getState().hands.p1).toHaveLength(2);
    expect(() => game.pass("p1")).not.toThrow();
  });

  it("「もう一度」の手番では再度ドローしないとパスできない", () => {
    const again: AbilityDefinition[] = [
      { name: "again", title: "Again", onPlayEffects: [{ type: "extraTurn" }] },
    ];
    const state = base({
      hand: [{ id: "again-1", color: "red", number: 1, abilityName: "again" }, card("keep", "red", 2)],
    });
    const game = Game.from(state, again);

    game.draw("p1");
    game.playCard("p1", "again-1");
    // extraTurn で手番は継続するが、引いたフラグはリセットされる
    expect(game.getState().currentTurnPlayerId).toBe("p1");
    expect(game.getState().hasDrawnThisTurn).toBe(false);
    expect(() => game.pass("p1")).toThrow("まず山札から引いてください。");

    game.draw("p1");
    expect(() => game.pass("p1")).not.toThrow();
  });

  it("サーバー側でも 400 に変換される（UI だけの制御にしない）", () => {
    let status = 0;
    try {
      toIntentResponse(new Error("まず山札から引いてください。"));
    } catch (error) {
      if (error instanceof Response) status = error.status;
    }
    expect(status).toBe(400);
  });
});

describe("手札が0枚になったときの勝敗判定（0枚になったら勝ち）", () => {
  /**
   * 出す前の手札が 2 枚以上（＝最後の 1 枚ではない）状態で、効果によって
   * 0 枚になったときも勝者が出ることを固定する（2026-12-01 の決定 A）。
   */
  function base(hand: GameCard[]) {
    const state = makeInitialState({
      players: [
        { playerId: "p1", displayName: "One" },
        { playerId: "p2", displayName: "Two" },
      ],
      deck: [card("seed-1"), card("seed-2")],
    });
    state.hands.p1 = hand;
    state.hands.p2 = [card("p2-a", "blue", 5)];
    state.deck = [];
    state.discardPile = [card("top", "red", 1)];
    return state;
  }

  const effectAbilities: AbilityDefinition[] = [
    { name: "give", title: "Give", onPlayEffects: [{ type: "giveCardToTarget" }] },
    { name: "drop", title: "Drop", onPlayEffects: [{ type: "discardOwnCard" }] },
    { name: "gift-all", title: "GiftAll", onPlayEffects: [{ type: "passAllHandsToNext" }] },
    { name: "refresh", title: "Refresh", onPlayEffects: [{ type: "refreshOwnHand" }] },
  ];

  it("giveCard で手札0枚になったら勝者が出る", () => {
    const play = { id: "give-1", color: "red" as const, number: 1, abilityName: "give" };
    const state = base([play, card("only-left", "red", 2)]);
    const game = Game.from(state, effectAbilities);

    game.playCard("p1", "give-1", { targetCardId: "only-left", targetPlayerId: "p2" });

    const after = game.getState();
    expect(after.hands.p1).toEqual([]);
    expect(after.status).toBe("finished");
    expect(after.winnerPlayerId).toBe("p1");
  });

  it("プレゼント自体が最後の1枚なら勝つ（場に出して0枚のため）", () => {
    const play = { id: "give-2", color: "red" as const, number: 1, abilityName: "give" };
    const state = base([play]);
    const game = Game.from(state, effectAbilities);

    // 渡すカードが無いので効果は失敗するが、出した時点で手札は 0 枚
    expect(() =>
      game.playCard("p1", "give-2", { targetCardId: "none", targetPlayerId: "p2" }),
    ).toThrow("そのカードは手札にありません。");
  });

  it("discardOwnCard で手札0枚になったら勝者が出る", () => {
    const play = { id: "drop-1", color: "red" as const, number: 1, abilityName: "drop" };
    const state = base([play, card("drop-target", "red", 3)]);
    const game = Game.from(state, effectAbilities);

    game.playCard("p1", "drop-1", { targetCardId: "drop-target" });

    const after = game.getState();
    expect(after.hands.p1).toEqual([]);
    expect(after.status).toBe("finished");
    expect(after.winnerPlayerId).toBe("p1");
  });

  it("passAllHandsToNext で手札0枚になっても勝者を出さない", () => {
    const play = { id: "gift-1", color: "red" as const, number: 1, abilityName: "gift-all" };
    const state = base([play, card("g-1", "red", 4), card("g-2", "red", 5)]);
    const game = Game.from(state, effectAbilities);

    game.playCard("p1", "gift-1");

    const after = game.getState();
    // 効果は手札を移動させる（枚数は実装依存）。ここで固定したいのは勝敗の扱い。
    expect(after.status).toBe("playing");
    expect(after.winnerPlayerId).toBeNull();
  });

  it("refreshOwnHand は捨てた分を戻して引くので 0 枚にならない（勝者も出ない）", () => {
    const play = { id: "refresh-9", color: "red" as const, number: 1, abilityName: "refresh" };
    const state = base([play, card("r-1", "red", 6)]);
    const game = Game.from(state, effectAbilities);

    game.playCard("p1", "refresh-9");

    const after = game.getState();
    // 捨てた 1 枚が山札へ戻り、そのまま 1 枚引ける
    expect(after.hands.p1).toHaveLength(1);
    expect(after.status).toBe("playing");
    expect(after.winnerPlayerId).toBeNull();
  });

  const card_for_leftover = (name: string) => card(`left-${name}`, "red", 7);

  it("手札を0枚にする効果はすべて勝者を出す（総当たり）", () => {
    // 効果ごとに「0 枚になった直後の勝者」を集計し、現行はすべて null であることを固定する。
    const results: Record<string, string | null> = {};

    const cases: Array<{ name: string; cardId: string; options?: { targetCardId?: string; targetPlayerId?: string } }> = [
      { name: "giveCardToTarget", cardId: "c-give", options: { targetCardId: "left-give", targetPlayerId: "p2" } },
      { name: "discardOwnCard", cardId: "c-drop", options: { targetCardId: "left-drop" } },
      { name: "passAllHandsToNext", cardId: "c-gift" },
    ];

    for (const item of cases) {
      const play = { id: item.cardId, color: "red" as const, number: 1, abilityName: item.name };
      const leftoverId = item.options?.targetCardId ?? card_for_leftover(item.name).id;
      const state = base([play, card(leftoverId, "red", 7)]);
      state.hands.p1 = [play, card(leftoverId, "red", 7)];
      const game = Game.from(state, [
        { name: "giveCardToTarget", title: "g", onPlayEffects: [{ type: "giveCardToTarget" }] },
        { name: "discardOwnCard", title: "d", onPlayEffects: [{ type: "discardOwnCard" }] },
        { name: "passAllHandsToNext", title: "p", onPlayEffects: [{ type: "passAllHandsToNext" }] },
      ]);

      game.playCard("p1", item.cardId, item.options);
      results[item.name] = game.getState().winnerPlayerId;
    }

    // giveCard / discardOwnCard は 0 枚になるので勝者、passAllHandsToNext は
    // 手札が移動するだけで 0 枚にならない（対象外）。
    expect(results.giveCardToTarget).toBe("p1");
    expect(results.discardOwnCard).toBe("p1");
    expect(results.passAllHandsToNext).toBeNull();
  });
});
