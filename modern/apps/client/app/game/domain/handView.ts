import { canPlayWithTraits } from "../abilities/AbilityEngine";
import type { AbilityDefinition } from "../abilities/AbilityTypes";
import type { GameCard, GameState } from "./GameState";

/** 出す前に選ばせるもの。null はそのまま出せる。 */
export type HandCardRequirement = "card" | "playerThenCard" | null;

export type HandCardView = {
  card: GameCard;
  /** アビリティの日本語名（DB の title）。 */
  abilityTitle: string | null;
  playable: boolean;
  /** 出せない理由。サーバーの 400 文言とは別に、押す前に見せる用。 */
  reason: string | null;
  requirement: HandCardRequirement;
  /** 何を選ぶかの案内。 */
  targetHint: string | null;
};

/**
 * 場の一番上に対して、このカードが出せるか。
 * Game.isPlayableCard と同じ規則（canPlayRule は trait より優先）。
 */
export function isCardPlayable(
  card: GameCard,
  top: GameCard | null,
  ability: AbilityDefinition | null,
): boolean {
  const baseCanPlay = !top || top.color === card.color || top.number === card.number;
  const rule = ability?.canPlayRule ?? null;
  if (rule?.type === "never") return false;
  const ruleBase = rule?.type === "always" ? true : baseCanPlay;
  return canPlayWithTraits(ruleBase, ability?.traitEffects);
}

function requirementOf(
  ability: AbilityDefinition | null,
  copiedAbility: AbilityDefinition | null = null,
): HandCardRequirement {
  const own = ability?.onPlayEffects ?? [];
  // copy は「コピー元の効果」を実行するので、対象選択もコピー元に合わせる。
  const effects =
    own.some((e) => e.type === "copyPreviousOnPlay") && copiedAbility
      ? (copiedAbility.onPlayEffects ?? [])
      : own;
  if (effects.some((e) => e.type === "giveCardToTarget")) return "playerThenCard";
  if (effects.some((e) => e.type === "discardOwnCard" || e.type === "transformOwnCardAbility")) {
    return "card";
  }
  return null;
}

const COLOR_LABEL: Record<string, string> = {
  red: "赤",
  green: "緑",
  blue: "青",
  yellow: "黄",
};

/** 画面に出す色名（DB の色コードを日本語にする）。 */
export function colorLabel(color: string): string {
  return COLOR_LABEL[color] ?? color;
}

/**
 * 手札の上に常時出す「何を出せるか」。
 * 場の一番上に合わせて説明を変える（場が無ければ何でも出せる）。
 */
export function playableHint(top: GameCard | null): string {
  if (!top) return "場にカードがありません。どのカードでも出せます";
  return `${colorLabel(top.color)}、または${top.number}を出せます`;
}

/** 場札・手札の読み上げ用の表記（例: 「青 4」）。色は必ず日本語名で出す。 */
export function cardFaceLabel(card: GameCard): string {
  return `${colorLabel(card.color)} ${card.number}`;
}

/** 場に合わせられる条件だけを取り出した短い形（例: 「青か4」「どのカードでも」）。 */
export function playableCondition(top: GameCard | null): string {
  if (!top) return "どのカードでも";
  return `${colorLabel(top.color)}か${top.number}`;
}

/** 手札の直上に出す案内。手番と条件を1行にまとめる。 */
export function turnGuide(top: GameCard | null): string {
  if (!top) return "あなたの手番｜どのカードでも出せます";
  return `あなたの手番｜${playableCondition(top)}を出せます`;
}

/**
 * 手札の直上の行に出す文言。自分の手番でない・対戦終了後は出さない（null）。
 * カード選択中は「何を選んだか」に切り替える。
 */
export function handHintLine(args: {
  isViewerTurn: boolean;
  isOver: boolean;
  top: GameCard | null;
  selectedCard: GameCard | null;
}): string | null {
  if (args.isOver || !args.isViewerTurn) return null;
  if (args.selectedCard) return `選んだカード：${cardFaceLabel(args.selectedCard)}（Esc で解除）`;
  return turnGuide(args.top);
}

/** 出せない理由。押す前・フォーカス時に見せる用（サーバーの 400 文言とは別）。 */
export function unplayableReason(
  card: GameCard,
  top: GameCard | null,
  ability: AbilityDefinition | null,
): string {
  if (ability?.canPlayRule?.type === "never") {
    return `${ability.title || card.abilityName || "このカード"}は出せません`;
  }
  if (!top) return "場の色か数字を合わせてください";
  return `${colorLabel(top.color)}でも${top.number}でもありません`;
}

function hintOf(requirement: HandCardRequirement): string | null {
  if (requirement === "card") return "出す前に手札から1枚選びます";
  if (requirement === "playerThenCard") return "相手を選んでから、渡すカードを選びます";
  return null;
}

/** 手札を、出せるかどうかと必要な操作つきで返す。 */
export function describeHand(
  state: GameState | null | undefined,
  viewerPlayerId: string,
  abilitiesByName: Map<string, AbilityDefinition>,
): HandCardView[] {
  if (!state) return [];
  const hand = state.hands?.[viewerPlayerId] ?? [];
  const top = state.discardPile?.[0] ?? null;

  // copy のコピー元は「場の 2 番目」。
  const previous = state.discardPile?.[1] ?? null;
  const previousAbility = previous?.abilityName
    ? (abilitiesByName.get(previous.abilityName) ?? null)
    : null;

  return hand.map((card) => {
    const ability = card.abilityName ? (abilitiesByName.get(card.abilityName) ?? null) : null;
    const playable = isCardPlayable(card, top, ability);
    const requirement = playable ? requirementOf(ability, previousAbility) : null;
    const reason = playable ? null : unplayableReason(card, top, ability);
    return {
      card,
      abilityTitle: ability?.title ?? null,
      playable,
      reason,
      requirement,
      targetHint: hintOf(requirement),
    };
  });
}
