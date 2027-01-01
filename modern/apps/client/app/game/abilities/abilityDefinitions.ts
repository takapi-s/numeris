import type { AbilityCanPlayRule, AbilityEffect, TraitEffect } from "./AbilityTypes";

/**
 * アビリティ 22 種の効果定義（明示テーブル）。
 *
 * ここが「シードが DB に書く内容」の唯一の正。名前から効果を推測しない。
 * - `packages/db/seeds/seed-numeris-abilities.ts` がこの表をそのまま `abilities` に書く。
 * - `abilities.test.ts` がこの表をそのままゲームに通して、22 種の挙動を固定する。
 * - 効果タイプは `AbilityEngine` の実装済み 15 種のみを使う（`findUnimplementedEffects` が空になること）。
 *
 * 表に無い名前が CSV に増えたらシードは失敗する（黙って `on_play_effects = NULL` を書かない）。
 */
export type AbilityRuleSet = {
  name: string;
  canPlayRule: AbilityCanPlayRule | null;
  onPlayEffects: AbilityEffect[];
  traitEffects: TraitEffect[] | null;
};

/** 効果なし（ただのカード）。 */
const NO_EFFECTS: AbilityEffect[] = [];

/**
 * 22 種の定義。並びは `packages/db/seeds/data/NormalDeck.csv` と同じ。
 * 出せない・常時有効のアビリティは on_play_effects が空配列で、規則は can_play_rule / trait_effects に置く。
 */
export const ABILITY_RULES: AbilityRuleSet[] = [
  // 効果なし（ただのカード）
  { name: "normal", canPlayRule: null, onPlayEffects: NO_EFFECTS, traitEffects: null },
  // 次の人を 1 人飛ばす
  { name: "skip", canPlayRule: null, onPlayEffects: [{ type: "skipNext" }], traitEffects: null },
  // 次の人が 1 枚引く
  {
    name: "draw",
    canPlayRule: null,
    onPlayEffects: [{ type: "draw", target: "next", n: 1 }],
    traitEffects: null,
  },
  // ターンの順番を逆にする
  {
    name: "reverse",
    canPlayRule: null,
    onPlayEffects: [{ type: "reverseTurnOrder" }],
    traitEffects: null,
  },
  // 自分以外の全員が 2 枚引く
  {
    name: "drawTwoAll",
    canPlayRule: null,
    onPlayEffects: [{ type: "draw", target: "allOpponents", n: 2 }],
    traitEffects: null,
  },
  // 次の人と手札を丸ごと交換する
  {
    name: "forceTrade",
    canPlayRule: null,
    onPlayEffects: [{ type: "tradeWithNext" }],
    traitEffects: null,
  },
  // 全員の手札を次の人へ回す
  {
    name: "swap",
    canPlayRule: null,
    onPlayEffects: [{ type: "passAllHandsToNext" }],
    traitEffects: null,
  },
  // 手番を進めず、自分がもう一度行う
  {
    name: "extraTurn",
    canPlayRule: null,
    onPlayEffects: [{ type: "extraTurn" }],
    traitEffects: null,
  },
  // 出したカードと同じ数字の手札を全部捨てる
  {
    name: "chain",
    canPlayRule: null,
    onPlayEffects: [{ type: "chainSameNumber" }],
    traitEffects: null,
  },
  // 手札を 1 枚選んで捨てる（対象カードの指定が必要）
  {
    name: "discard",
    canPlayRule: null,
    onPlayEffects: [{ type: "discardOwnCard" }],
    traitEffects: null,
  },
  // 自分以外の全員が 1 枚引く
  {
    name: "opponentDraw",
    canPlayRule: null,
    onPlayEffects: [{ type: "draw", target: "allOpponents", n: 1 }],
    traitEffects: null,
  },
  // 選んだ相手に手札を 1 枚渡す（相手と対象カードの指定が必要）
  {
    name: "giveCard",
    canPlayRule: null,
    onPlayEffects: [{ type: "giveCardToTarget" }],
    traitEffects: null,
  },
  // 直前に場に出ていたカードの効果を繰り返す
  {
    name: "copy",
    canPlayRule: null,
    onPlayEffects: [{ type: "copyPreviousOnPlay" }],
    traitEffects: null,
  },
  // 自分も含め、手札 2 枚以下の人が 2 枚引く
  {
    name: "lightning",
    canPlayRule: null,
    onPlayEffects: [{ type: "drawIfFewCards", target: "all", threshold: 2, n: 2 }],
    traitEffects: null,
  },
  // 出せない（どの状況でも出せない。虹でも覆らない）
  {
    name: "reaper",
    canPlayRule: { type: "never" },
    onPlayEffects: NO_EFFECTS,
    traitEffects: null,
  },
  // 自分の手札 1 枚を「死神」に変える（対象カードの指定が必要）
  {
    name: "curse",
    canPlayRule: null,
    onPlayEffects: [{ type: "transformOwnCardAbility", to: "reaper" }],
    traitEffects: null,
  },
  // 手札を全部捨てて同じ枚数引く
  {
    name: "refresh",
    canPlayRule: null,
    onPlayEffects: [{ type: "refreshOwnHand" }],
    traitEffects: null,
  },
  // 出した後に手札が 1 枚以下なら 2 枚引く
  {
    name: "Uno",
    canPlayRule: null,
    onPlayEffects: [{ type: "drawIfFewCards", target: "self", threshold: 1, n: 2 }],
    traitEffects: null,
  },
  // 常時: どの色・どの数字でも出せる
  {
    name: "rainbow",
    canPlayRule: null,
    onPlayEffects: NO_EFFECTS,
    traitEffects: [{ type: "canPlayOverride", value: "always" }],
  },
  // 直前のカードと色も数字も一致していれば 2 枚捨て、違えば 1 枚引く
  {
    name: "perfect",
    canPlayRule: null,
    onPlayEffects: [{ type: "perfectMatch", matchDiscardN: 2, mismatchDrawN: 1 }],
    traitEffects: null,
  },
  // 手札 1 枚を「虹」に変える（対象カードの指定が必要）
  {
    name: "prism",
    canPlayRule: null,
    onPlayEffects: [{ type: "transformOwnCardAbility", to: "rainbow" }],
    traitEffects: null,
  },
  // 手札を 2 枚捨てて 2 枚引く
  {
    name: "rebuild",
    canPlayRule: null,
    onPlayEffects: [{ type: "discardThenDraw", discardN: 2, drawN: 2 }],
    traitEffects: null,
  },
];

/** 名前から定義を引く。表に無ければ null（シードはこれを失敗として扱う）。 */
export function abilityRuleFor(name: string): AbilityRuleSet | null {
  return ABILITY_RULES.find((a) => a.name === name) ?? null;
}
