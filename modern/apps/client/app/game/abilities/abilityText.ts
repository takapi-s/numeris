import type { AbilityName } from "./AbilityTypes";

/**
 * カード効果の説明文の単一ソース。
 *
 * 正は `modern/docs/game-rules.md` の 4 章（アビリティ 22 種）の表。
 * ここを直したら docs も直す、docs を直したらここも直す（食い違わせない）。
 * 説明は 1 行・全角 20 文字以内。`@design` が文言を確定したら
 * `modern/docs/design-spec-figma.md` の追記に合わせて更新する。
 */
export type AbilityText = {
  name: AbilityName;
  /** カード面に出す日本語名（abilities.title と同じ）。 */
  title: string;
  /** 1 行の効果説明（全角 20 文字以内）。 */
  description: string;
};

export const ABILITY_TEXTS: readonly AbilityText[] = [
  { name: "normal", title: "ただのカード", description: "効果なし" },
  { name: "skip", title: "スキップ", description: "次の人を1人飛ばす" },
  { name: "draw", title: "ドロー", description: "次の人が1枚引く" },
  { name: "reverse", title: "リバース", description: "ターンの順番を逆にする" },
  { name: "drawTwoAll", title: "噴火", description: "自分以外の全員が2枚引く" },
  { name: "opponentDraw", title: "サイクロン", description: "自分以外の全員が1枚引く" },
  { name: "rainbow", title: "虹", description: "どの色・数字でも出せる" },
  { name: "forceTrade", title: "トレード", description: "次の人と手札を交換する" },
  { name: "swap", title: "スワップ", description: "全員の手札を次の人へ回す" },
  { name: "extraTurn", title: "もう一度", description: "手番を進めずもう一度行う" },
  { name: "chain", title: "チェイン", description: "同じ数字の手札を全部捨てる" },
  { name: "discard", title: "ごみ捨て", description: "手札を1枚選んで捨てる" },
  { name: "giveCard", title: "プレゼント", description: "選んだ相手に手札を1枚渡す" },
  { name: "copy", title: "コピー", description: "直前のカードの効果を繰り返す" },
  { name: "lightning", title: "光よ!!", description: "手札2枚以下の人が2枚引く" },
  { name: "reaper", title: "死神", description: "このカードは出せない" },
  { name: "curse", title: "呪い", description: "手札1枚を死神に変える" },
  { name: "refresh", title: "リフレッシュ", description: "手札を全部捨て同じ枚数引く" },
  { name: "Uno", title: "ウノ!", description: "出した後1枚以下なら2枚引く" },
  { name: "perfect", title: "パーフェクト", description: "色も数字も一致なら2枚捨てる" },
  { name: "prism", title: "プリズム", description: "手札1枚を虹に変える" },
  { name: "rebuild", title: "再構成", description: "手札2枚を捨てて2枚引く" },
] as const;

const BY_NAME = new Map<string, AbilityText>(ABILITY_TEXTS.map((t) => [t.name, t]));

/** 効果名から説明を引く。未知の name では null。 */
export function abilityDescription(name: string | null | undefined): string | null {
  if (!name) return null;
  return BY_NAME.get(name)?.description ?? null;
}

/** 効果名から日本語名を引く。未知の name では null。 */
export function abilityTitleOf(name: string | null | undefined): string | null {
  if (!name) return null;
  return BY_NAME.get(name)?.title ?? null;
}

/** ルールパネル用の一覧（docs の並び順）。 */
export function abilityTextList(): readonly AbilityText[] {
  return ABILITY_TEXTS;
}
