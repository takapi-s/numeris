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
  { name: "forceTrade", title: "トレード", description: "次の人と手札を全部交換" },
  { name: "swap", title: "スワップ", description: "全員の手札を次の人へ回す" },
  { name: "extraTurn", title: "もう一度", description: "手番を進めずもう一度行う" },
  { name: "chain", title: "チェイン", description: "同じ数字の手札を全部捨てる" },
  { name: "discard", title: "ごみ捨て", description: "手札を1枚選んで捨てる" },
  { name: "giveCard", title: "プレゼント", description: "選んだ相手に手札を1枚渡す" },
  { name: "copy", title: "コピー", description: "直前のカードの効果を繰り返す" },
  { name: "lightning", title: "光よ!!", description: "自分も含め手札2枚以下の人が2枚引く" },
  { name: "reaper", title: "死神", description: "このカードは出せない" },
  { name: "curse", title: "呪い", description: "自分の手札1枚を死神に変える" },
  { name: "refresh", title: "リフレッシュ", description: "手札を全部捨て同じ枚数引く" },
  { name: "Uno", title: "ウノ!", description: "出した後、手札1枚以下なら2枚引く" },
  { name: "perfect", title: "パーフェクト", description: "色も数字も一致で2枚捨て、違えば1枚引く" },
  { name: "prism", title: "プリズム", description: "手札1枚を虹に変える（何でも出せる）" },
  { name: "rebuild", title: "再構成", description: "手札2枚を捨てて2枚引く" },
] as const;

const BY_NAME = new Map<string, AbilityText>(ABILITY_TEXTS.map((t) => [t.name, t]));

/** ルールパネルのグループ。22種を過不足なく1回ずつ含む。 */
export type AbilityGroup = {
  /** パネルの見出し。 */
  title: string;
  /** グループに属する効果名（表示順）。 */
  names: readonly AbilityName[];
};

export const ABILITY_GROUPS: readonly AbilityGroup[] = [
  { title: "引く", names: ["skip", "draw", "drawTwoAll", "opponentDraw", "refresh", "Uno"] },
  {
    title: "手札を動かす",
    names: ["rebuild", "discard", "giveCard", "chain", "swap", "forceTrade"],
  },
  { title: "手番", names: ["reverse", "extraTurn"] },
  {
    title: "特殊",
    names: ["normal", "rainbow", "copy", "lightning", "reaper", "curse", "prism", "perfect"],
  },
] as const;

/** 1行の説明では言い切れない補足（ルールパネルの注記）。 */
export const ABILITY_NOTES: readonly { name: AbilityName; note: string }[] = [
  { name: "copy", note: "コピーは相手やカードを選ぶ効果は繰り返しません" },
  { name: "extraTurn", note: "もう一度の手番では山札から1枚引けます" },
  { name: "rebuild", note: "手札が2枚未満なら残り全部を捨てます" },
] as const;

/** 効果名から名前・説明をまとめて引く。未知の name では null。 */
export function abilityTextOf(name: string): AbilityText | null {
  return BY_NAME.get(name) ?? null;
}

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
