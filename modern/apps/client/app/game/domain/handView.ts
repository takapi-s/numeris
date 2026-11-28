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

function requirementOf(ability: AbilityDefinition | null): HandCardRequirement {
  const effects = ability?.onPlayEffects ?? [];
  if (effects.some((e) => e.type === "giveCardToTarget")) return "playerThenCard";
  if (
    effects.some((e) => e.type === "discardOwnCard" || e.type === "transformOwnCardAbility")
  ) {
    return "card";
  }
  return null;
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

  return hand.map((card) => {
    const ability = card.abilityName ? (abilitiesByName.get(card.abilityName) ?? null) : null;
    const playable = isCardPlayable(card, top, ability);
    const requirement = playable ? requirementOf(ability) : null;
    let reason: string | null = null;
    if (!playable) {
      reason =
        ability?.canPlayRule?.type === "never"
          ? "このカードは場に出せません"
          : "場の色か数字を合わせてください";
    }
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
