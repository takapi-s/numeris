import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { findUnimplementedEffects } from "../abilities/AbilityEngine";
import type { AbilityDefinition, AbilityEffect } from "../abilities/AbilityTypes";
import { ABILITY_RULES } from "../abilities/abilityDefinitions";
import { Game, makeInitialState } from "./Game";
import type { GameCard, GameState } from "./GameState";

const card = (id: string, color: GameCard["color"] = "green", number = 5): GameCard => ({
  id,
  color,
  number,
});

/** DB の abilities テーブルと同じ形の定義を作る。 */
const ability = (
  name: string,
  onPlayEffects: AbilityEffect[] | null = null,
  extra: Partial<AbilityDefinition> = {},
): AbilityDefinition => ({ name, title: name, onPlayEffects, ...extra });

/**
 * テスト対象は「シードが DB に書くのと同じ表」。
 * 効果をテスト側にもう一度書くと、片方だけ直されてテストが通る（＝DB が空でも緑になる）ので、
 * ここは `abilityDefinitions.ts` の明示テーブルをそのまま使う。
 */
const ABILITIES: AbilityDefinition[] = ABILITY_RULES.map((rule) => ({
  name: rule.name,
  title: rule.name,
  canPlayRule: rule.canPlayRule,
  onPlayEffects: rule.onPlayEffects,
  traitEffects: rule.traitEffects,
}));

function baseState(playerCount = 3, handSize = 3): GameState {
  const players = Array.from({ length: playerCount }, (_, i) => ({
    playerId: `p${i + 1}`,
    displayName: `P${i + 1}`,
  }));
  const deck: GameCard[] = [];
  for (let i = 0; i < 60; i++) deck.push(card(`d${i}`, "green", 5));
  const state = makeInitialState({ players, deck });
  state.discardPile = [card("top", "red", 1)];
  state.deck = [];
  for (let i = 0; i < 40; i++) state.deck.push(card(`deck${i}`, "green", 5));
  for (const p of players) {
    state.hands[p.playerId] = Array.from({ length: handSize }, (_, i) =>
      card(`${p.playerId}-h${i}`, "green", 5),
    );
  }
  return state;
}

/** p1 の手札の先頭に「出せるカード」を差し込む。 */
function givePlayable(state: GameState, abilityName: string | null, id = "played"): GameCard {
  const played: GameCard = { ...card(id, "red", 1), abilityName };
  state.hands.p1 = [played, ...(state.hands.p1 ?? [])];
  return played;
}

const handSize = (state: GameState, pid: string) => state.hands[pid]?.length ?? 0;

describe("アビリティ: ターン進行", () => {
  it("skip は 3 人で次の人を 1 人飛ばす", () => {
    const state = baseState(3);
    givePlayable(state, "skip");
    const game = Game.from(state, ABILITIES);

    game.playCard("p1", "played");

    expect(game.getState().currentTurnPlayerId).toBe("p3");
  });

  it("skip は 2 人では自分に戻る（相手を飛ばすため）", () => {
    const state = baseState(2);
    givePlayable(state, "skip");
    const game = Game.from(state, ABILITIES);

    game.playCard("p1", "played");

    expect(game.getState().currentTurnPlayerId).toBe("p1");
  });

  it("skip は 4 人で 3 人目に移る", () => {
    const state = baseState(4);
    givePlayable(state, "skip");
    const game = Game.from(state, ABILITIES);

    game.playCard("p1", "played");

    expect(game.getState().currentTurnPlayerId).toBe("p3");
  });

  it("extraTurn は手番を進めない", () => {
    const state = baseState(3);
    givePlayable(state, "extraTurn");
    const game = Game.from(state, ABILITIES);

    game.playCard("p1", "played");

    expect(game.getState().currentTurnPlayerId).toBe("p1");
    expect(game.getState().turnNumber).toBe(1);
  });

  it("reverse は向きを反転して逆隣へ移す", () => {
    const state = baseState(3);
    givePlayable(state, "reverse");
    const game = Game.from(state, ABILITIES);

    game.playCard("p1", "played");

    expect(game.getState().direction).toBe(-1);
    expect(game.getState().currentTurnPlayerId).toBe("p3");
  });

  it("normal は手番だけ進める", () => {
    const state = baseState(3);
    givePlayable(state, "normal");
    const game = Game.from(state, ABILITIES);

    game.playCard("p1", "played");

    expect(game.getState().currentTurnPlayerId).toBe("p2");
  });
});

describe("アビリティ: ドロー", () => {
  it("draw は次の人が 1 枚引く", () => {
    const state = baseState(3);
    givePlayable(state, "draw");
    const game = Game.from(state, ABILITIES);
    const before = handSize(state, "p2");

    game.playCard("p1", "played");

    expect(handSize(game.getState(), "p2")).toBe(before + 1);
  });

  it("drawTwoAll は自分以外の全員が 2 枚引く", () => {
    const state = baseState(4);
    givePlayable(state, "drawTwoAll");
    const game = Game.from(state, ABILITIES);

    game.playCard("p1", "played");

    const next = game.getState();
    expect(handSize(next, "p2")).toBe(5);
    expect(handSize(next, "p3")).toBe(5);
    expect(handSize(next, "p4")).toBe(5);
    expect(handSize(next, "p1")).toBe(3);
  });

  it("opponentDraw は自分以外の全員が 1 枚引く", () => {
    const state = baseState(3);
    givePlayable(state, "opponentDraw");
    const game = Game.from(state, ABILITIES);

    game.playCard("p1", "played");

    const next = game.getState();
    expect(handSize(next, "p2")).toBe(4);
    expect(handSize(next, "p3")).toBe(4);
  });

  it("Uno は出した後に手札が 1 枚以下なら 2 枚引く", () => {
    const state = baseState(3, 1);
    const played = givePlayable(state, "Uno");
    // 出したら 0 枚になる状態にする
    state.hands.p1 = [played];
    const game = Game.from(state, ABILITIES);

    game.playCard("p1", "played");

    expect(handSize(game.getState(), "p1")).toBe(2);
  });

  it("Uno は手札が 2 枚以上残るなら何もしない", () => {
    const state = baseState(3, 3);
    givePlayable(state, "Uno");
    const game = Game.from(state, ABILITIES);

    game.playCard("p1", "played");

    expect(handSize(game.getState(), "p1")).toBe(3);
  });

  it("lightning は出した本人も対象に含む", () => {
    const state = baseState(3, 2);
    givePlayable(state, "lightning"); // 出した後 2 枚になる
    const game = Game.from(state, ABILITIES);

    game.playCard("p1", "played");

    const next = game.getState();
    expect(handSize(next, "p1")).toBe(4); // 2 -> +2（自分も対象）
    expect(handSize(next, "p2")).toBe(4);
    expect(handSize(next, "p3")).toBe(4);
  });

  it("lightning は手札 2 枚以下のプレイヤーが 2 枚引く", () => {
    const state = baseState(4, 3);
    state.hands.p2 = [card("p2-a"), card("p2-b")];
    state.hands.p3 = [card("p3-a"), card("p3-b"), card("p3-c"), card("p3-d"), card("p3-e")];
    state.hands.p4 = [card("p4-a")];
    givePlayable(state, "lightning");
    const game = Game.from(state, ABILITIES);

    game.playCard("p1", "played");

    const next = game.getState();
    expect(handSize(next, "p1")).toBe(3); // 出した後の 3 枚は対象外
    expect(handSize(next, "p2")).toBe(4); // 2 枚 -> +2
    expect(handSize(next, "p3")).toBe(5); // 5 枚は対象外
    expect(handSize(next, "p4")).toBe(3); // 1 枚 -> +2
  });
});

describe("アビリティ: 手札操作", () => {
  it("chain は同じ数字のカードをすべて捨てる", () => {
    const state = baseState(3);
    state.hands.p1 = [
      { ...card("played", "red", 1), abilityName: "chain" },
      card("same-1", "green", 1),
      card("same-2", "blue", 1),
      card("other", "green", 5),
    ];
    const game = Game.from(state, ABILITIES);

    game.playCard("p1", "played");

    expect(game.getState().hands.p1?.map((c) => c.id)).toEqual(["other"]);
  });

  it("refresh は手札を捨てて同じ枚数だけ引く", () => {
    const state = baseState(3, 3);
    givePlayable(state, "refresh");
    const game = Game.from(state, ABILITIES);

    game.playCard("p1", "played");

    expect(handSize(game.getState(), "p1")).toBe(3);
  });

  it("rebuild は 2 枚捨てて 2 枚引く", () => {
    const state = baseState(3, 4);
    givePlayable(state, "rebuild");
    const game = Game.from(state, ABILITIES);

    game.playCard("p1", "played");

    expect(handSize(game.getState(), "p1")).toBe(4);
  });

  it("perfect は色も数字も一致していれば 2 枚捨てる", () => {
    const state = baseState(3, 3);
    state.discardPile = [card("prev", "red", 1)];
    givePlayable(state, "perfect");
    const game = Game.from(state, ABILITIES);

    game.playCard("p1", "played");

    // 出した後 3 枚 -> 2 枚捨てて 1 枚残る
    expect(handSize(game.getState(), "p1")).toBe(1);
  });

  it("perfect は一致しなければ 1 枚引く", () => {
    const state = baseState(3, 3);
    state.discardPile = [card("prev", "red", 9)];
    givePlayable(state, "perfect");
    const game = Game.from(state, ABILITIES);

    game.playCard("p1", "played");

    expect(handSize(game.getState(), "p1")).toBe(4);
  });

  it("swap は全員の手札を次の人へ渡す", () => {
    const state = baseState(3, 2);
    state.hands.p1 = [card("p1-a"), card("p1-b")];
    state.hands.p2 = [card("p2-a"), card("p2-b")];
    state.hands.p3 = [card("p3-a"), card("p3-b")];
    state.hands.p1 = [{ ...card("played", "red", 1), abilityName: "swap" }, ...state.hands.p1];
    const game = Game.from(state, ABILITIES);

    game.playCard("p1", "played");

    const next = game.getState();
    expect(next.hands.p2?.map((c) => c.id)).toEqual(["p1-a", "p1-b"]);
    expect(next.hands.p3?.map((c) => c.id)).toEqual(["p2-a", "p2-b"]);
    expect(next.hands.p1?.map((c) => c.id)).toEqual(["p3-a", "p3-b"]);
  });

  it("forceTrade は次の人と手札を交換する", () => {
    const state = baseState(3, 2);
    state.hands.p1 = [{ ...card("played", "red", 1), abilityName: "forceTrade" }, card("p1-a")];
    state.hands.p2 = [card("p2-a"), card("p2-b")];
    const game = Game.from(state, ABILITIES);

    game.playCard("p1", "played");

    const next = game.getState();
    expect(next.hands.p1?.map((c) => c.id)).toEqual(["p2-a", "p2-b"]);
    expect(next.hands.p2?.map((c) => c.id)).toEqual(["p1-a"]);
  });
});

describe("アビリティ: 直前のカード", () => {
  it("copy は直前に出たカードの効果を繰り返す", () => {
    const state = baseState(3);
    state.discardPile = [{ ...card("prev", "red", 1), abilityName: "draw" }];
    givePlayable(state, "copy");
    const game = Game.from(state, ABILITIES);
    const before = handSize(state, "p2");

    game.playCard("p1", "played");

    expect(handSize(game.getState(), "p2")).toBe(before + 1);
  });

  it("copy は対象指定が必要な効果を複製しない", () => {
    const state = baseState(3);
    state.discardPile = [{ ...card("prev", "red", 1), abilityName: "discard" }];
    givePlayable(state, "copy");
    const game = Game.from(state, ABILITIES);

    expect(() => game.playCard("p1", "played")).not.toThrow();
  });
});

describe("アビリティ: 対象を選ぶ", () => {
  it("discard は指定したカードを手札から捨てる", () => {
    const state = baseState(3, 3);
    givePlayable(state, "discard");
    const game = Game.from(state, ABILITIES);

    game.playCard("p1", "played", { targetCardId: "p1-h1" });

    expect(game.getState().hands.p1?.map((c) => c.id)).not.toContain("p1-h1");
  });

  it("discard は対象が無いとエラーになる", () => {
    const state = baseState(3, 3);
    givePlayable(state, "discard");
    const game = Game.from(state, ABILITIES);

    expect(() => game.playCard("p1", "played")).toThrow("捨てるカードを選んでください。");
  });

  it("giveCard は指定したカードを相手に渡す", () => {
    const state = baseState(3, 3);
    givePlayable(state, "giveCard");
    const game = Game.from(state, ABILITIES);

    game.playCard("p1", "played", { targetCardId: "p1-h1", targetPlayerId: "p2" });

    const next = game.getState();
    expect(next.hands.p2?.map((c) => c.id)).toContain("p1-h1");
    expect(next.hands.p1?.map((c) => c.id)).not.toContain("p1-h1");
  });

  it("giveCard は対象が無いとエラーになる", () => {
    const state = baseState(3, 3);
    givePlayable(state, "giveCard");
    const game = Game.from(state, ABILITIES);

    expect(() => game.playCard("p1", "played")).toThrow("渡す相手とカードを選んでください。");
  });

  it("curse は指定したカードを死神に変える", () => {
    const state = baseState(3, 3);
    givePlayable(state, "curse");
    const game = Game.from(state, ABILITIES);

    game.playCard("p1", "played", { targetCardId: "p1-h1" });

    const target = game.getState().hands.p1?.find((c) => c.id === "p1-h1");
    expect(target?.abilityName).toBe("reaper");
  });

  it("prism は指定したカードを虹に変える", () => {
    const state = baseState(3, 3);
    givePlayable(state, "prism");
    const game = Game.from(state, ABILITIES);

    game.playCard("p1", "played", { targetCardId: "p1-h1" });

    const target = game.getState().hands.p1?.find((c) => c.id === "p1-h1");
    expect(target?.abilityName).toBe("rainbow");
  });

  it("prism で虹に変えたカードは、色も数字も合わなくても次の手番で出せる", () => {
    const state = baseState(3, 3);
    givePlayable(state, "prism");
    const game = Game.from(state, ABILITIES);

    // 変身前の手札は [played, p1-h0, p1-h1, p1-h2]。場は赤1で、p1-h0 は緑5。
    game.playCard("p1", "played", { targetCardId: "p1-h0" });
    const afterTransform = game.getState();
    const ids = (afterTransform.hands.p1 ?? []).map((c) => c.id);
    // 変身は abilityName だけを書き換える。id・並び・枚数は変えず、重複も作らない。
    expect(ids).toEqual(["p1-h0", "p1-h1", "p1-h2"]);
    expect(new Set(ids).size).toBe(ids.length);
    expect(afterTransform.hands.p1?.find((c) => c.id === "p1-h0")?.abilityName).toBe("rainbow");
    expect(afterTransform.hands.p1?.find((c) => c.id === "p1-h0")?.color).toBe("green");

    // 手番を1周戻して、変身後のカードを実際に出す（rainbow の trait が効いていないと失敗する）。
    // パスは「引いてから」が前提になったため、各自 1 枚引いてからパスする
    game.draw("p2");
    game.pass("p2");
    game.draw("p3");
    game.pass("p3");
    expect(() => game.playCard("p1", "p1-h0")).not.toThrow();
    expect(game.getState().discardPile[0]?.id).toBe("p1-h0");
  });

  it("transform 系は対象が無いとエラーになる", () => {
    const state = baseState(3, 3);
    givePlayable(state, "prism");
    const game = Game.from(state, ABILITIES);

    expect(() => game.playCard("p1", "played")).toThrow("変えるカードを選んでください。");
  });
});

describe("出せる条件", () => {
  it("rainbow は色も数字も違っても出せる", () => {
    const state = baseState(3);
    const played: GameCard = { ...card("played", "blue", 9), abilityName: "rainbow" };
    state.hands.p1 = [played];
    const game = Game.from(state, ABILITIES);

    expect(() => game.playCard("p1", "played")).not.toThrow();
  });

  it("reaper は canPlayRule: never なので出せない", () => {
    const state = baseState(3);
    const played: GameCard = { ...card("played", "red", 1), abilityName: "reaper" };
    state.hands.p1 = [played];
    const game = Game.from(state, ABILITIES);

    expect(() => game.playCard("p1", "played")).toThrow("Cannot play this card");
  });

  it("場に合わないカードは出せない", () => {
    const state = baseState(3);
    const played: GameCard = { ...card("played", "blue", 9), abilityName: "normal" };
    state.hands.p1 = [played];
    const game = Game.from(state, ABILITIES);

    expect(() => game.playCard("p1", "played")).toThrow("Cannot play this card");
  });
});

describe("効果定義の検証", () => {
  it("22 種すべての効果タイプが実装済みである", () => {
    expect(ABILITIES).toHaveLength(22);
    expect(findUnimplementedEffects(ABILITIES)).toEqual([]);
  });

  it("効果定義は CSV の 22 種を過不足なく覆う（シードと同じ表）", async () => {
    const csv = await readFile(
      new URL("../../../../../packages/db/seeds/data/NormalDeck.csv", import.meta.url),
      "utf8",
    );
    const names = csv
      .split(/\r?\n/)
      .filter((line) => line.trim().length > 0)
      .slice(1)
      .map((line) => line.split(",")[0]?.trim() ?? "")
      .filter(Boolean);

    expect(names).toHaveLength(22);
    expect(ABILITY_RULES.map((a) => a.name).sort()).toEqual([...names].sort());
  });

  it("on_play_effects は 22 種すべて配列（null を書かない）で、空なのは normal / rainbow / reaper だけ", () => {
    for (const rule of ABILITY_RULES) {
      expect(Array.isArray(rule.onPlayEffects)).toBe(true);
    }
    const empty = ABILITY_RULES.filter((a) => a.onPlayEffects.length === 0).map((a) => a.name);
    expect(empty.sort()).toEqual(["normal", "rainbow", "reaper"]);
  });

  it("reaper は can_play_rule: never、rainbow は trait_effects で常時出せる", () => {
    const reaper = ABILITY_RULES.find((a) => a.name === "reaper");
    const rainbow = ABILITY_RULES.find((a) => a.name === "rainbow");
    expect(reaper?.canPlayRule).toEqual({ type: "never" });
    expect(rainbow?.traitEffects).toEqual([{ type: "canPlayOverride", value: "always" }]);
  });

  it("未知の効果タイプは検出される", () => {
    const unknown = ability("bogus", [{ type: "bogusEffect" } as unknown as AbilityEffect]);
    expect(findUnimplementedEffects([unknown])).toEqual(["bogusEffect"]);
  });

  it("onTurnStart の中の未知の効果も検出される", () => {
    const unknown = ability("trait-bogus", null, {
      traitEffects: [
        { type: "onTurnStart", effect: { type: "bogusTraitEffect" } as unknown as AbilityEffect },
      ],
    });
    expect(findUnimplementedEffects([unknown])).toEqual(["bogusTraitEffect"]);
  });
});

describe("copy が対象指定効果も複製する（2026-12-01 決定）", () => {
  const sets: AbilityDefinition[] = [
    { name: "copy", title: "コピー", onPlayEffects: [{ type: "copyPreviousOnPlay" }] },
    { name: "curse", title: "呪い", onPlayEffects: [{ type: "transformOwnCardAbility", to: "reaper" }] },
    { name: "give", title: "プレゼント", onPlayEffects: [{ type: "giveCardToTarget" }] },
    { name: "reaper", title: "死神", canPlayRule: { type: "never" } },
  ];

  function base(hand: GameCard[]) {
    const state = makeInitialState({
      players: [
        { playerId: "p1", displayName: "One" },
        { playerId: "p2", displayName: "Two" },
      ],
      deck: [card("seed-1"), card("seed-2"), card("seed-3")],
    });
    state.hands.p1 = hand;
    state.hands.p2 = [card("p2-a", "blue", 5)];
    // 場: [0] は直前に出たカード、[1] が copy のコピー元
    // 出すと先頭に入るので、コピー元（場の 2 番目になるカード）を先頭に置く
    state.discardPile = [{ id: "source-curse", color: "red", number: 2, abilityName: "curse" }];
    return state;
  }

  it("copy で呪い（対象指定）が発動し、選んだカードが変わる", () => {
    const copyCard: GameCard = { id: "copy-1", color: "red", number: 2, abilityName: "copy" };
    const victim = card("victim", "red", 3);
    const state = base([copyCard, victim]);
    const game = Game.from(state, sets);

    game.playCard("p1", "copy-1", { targetCardId: "victim" });

    const after = game.getState();
    expect(after.hands.p1?.find((c) => c.id === "victim")?.abilityName).toBe("reaper");
    const events = after.lastAbilityEvents ?? [];
    expect(events[0]?.via).toBe("copy");
    expect(events[0]?.sourceAbility).toBe("curse");
    expect(events[0]?.skippedReason).toBeNull();
  });

  it("対象を渡さないと、その効果だけスキップして理由を残す（play は成立）", () => {
    const copyCard: GameCard = { id: "copy-2", color: "red", number: 2, abilityName: "copy" };
    const state = base([copyCard, card("keep", "red", 4)]);
    const game = Game.from(state, sets);

    expect(() => game.playCard("p1", "copy-2")).not.toThrow();

    const after = game.getState();
    expect(after.hands.p1?.find((c) => c.id === "keep")?.abilityName).toBeUndefined();
    const events = after.lastAbilityEvents ?? [];
    expect(events[0]?.skippedReason).toBe("変えるカードを選んでください。");
    // 場には出ている（play 全体は巻き戻らない）
    expect(after.discardPile[0]?.id).toBe("copy-2");
  });

  it("コピー元が giveCard なら相手とカードの指定で発動する", () => {
    const copyCard: GameCard = { id: "copy-3", color: "red", number: 2, abilityName: "copy" };
    const gift = card("gift-me", "red", 5);
    const state = base([copyCard, gift]);
    state.discardPile = [{ id: "source-give", color: "red", number: 2, abilityName: "give" }];
    const game = Game.from(state, sets);

    game.playCard("p1", "copy-3", { targetCardId: "gift-me", targetPlayerId: "p2" });

    const after = game.getState();
    expect(after.hands.p1?.some((c) => c.id === "gift-me")).toBe(false);
    expect(after.hands.p2?.some((c) => c.id === "gift-me")).toBe(true);
    expect((after.lastAbilityEvents ?? [])[0]?.skippedReason).toBeNull();
  });

  it("他人の手札は対象にできない（actor はコピーした本人のまま）", () => {
    const copyCard: GameCard = { id: "copy-4", color: "red", number: 2, abilityName: "copy" };
    const state = base([copyCard, card("mine", "red", 6)]);
    const game = Game.from(state, sets);

    game.playCard("p1", "copy-4", { targetCardId: "p2-a", targetPlayerId: "p2" });

    const after = game.getState();
    expect(after.hands.p2?.[0]?.abilityName).toBeUndefined();
    expect((after.lastAbilityEvents ?? [])[0]?.skippedReason).toBe("そのカードは手札にありません。");
  });

  it("copy を copy しない（入れ子は 1 段まで）", () => {
    const copyCard: GameCard = { id: "copy-5", color: "red", number: 2, abilityName: "copy" };
    const state = base([copyCard, card("keep2", "red", 7)]);
    state.discardPile = [{ id: "source-copy", color: "red", number: 2, abilityName: "copy" }];
    const game = Game.from(state, sets);

    game.playCard("p1", "copy-5");

    const events = game.getState().lastAbilityEvents ?? [];
    expect(events[0]?.skippedReason).toBe("nested_copy");
  });
});
