export type AbilityName = string;

export type AbilityCanPlayRule =
  | { type: "always" }
  | { type: "matchColorOrNumber" }
  | { type: "never" };

export type AbilityEffect =
  | { type: "skipNext" }
  | { type: "reverseTurnOrder" }
  | { type: "draw"; target: "self" | "next" | "allOpponents"; n: number }
  | { type: "extraTurn" }
  | { type: "chainSameNumber" }
  | { type: "refreshOwnHand" }
  | { type: "discardThenDraw"; discardN: number; drawN: number }
  | { type: "perfectMatch"; matchDiscardN: number; mismatchDrawN: number }
  | { type: "drawIfFewCards"; target: "self" | "all"; threshold: number; n: number }
  | { type: "passAllHandsToNext" }
  | { type: "copyPreviousOnPlay" }
  | { type: "tradeWithNext" }
  | { type: "discardOwnCard" }
  | { type: "giveCardToTarget" }
  | { type: "transformOwnCardAbility"; to: AbilityName };

export type TraitEffect =
  | { type: "canPlayOverride"; value: "always" }
  | { type: "onTurnStart"; effect: AbilityEffect; oncePerTurn?: boolean };

export type AbilityDefinition = {
  name: AbilityName;
  title: string;
  canPlayRule?: AbilityCanPlayRule | null;
  onPlayEffects?: AbilityEffect[] | null;
  traitEffects?: TraitEffect[] | null;
};

/** カードを出したときに効果へ渡す文脈。 */
export type AbilityContext = {
  actorPlayerId: string;
  /** 出したカード。chain など「出したカードの内容」を使う効果が参照する。 */
  playedCard?: { id: string; color: string; number: number; abilityName?: AbilityName | null };
  /** 対話が必要な効果の対象カード。 */
  targetCardId?: string;
  /** 対話が必要な効果の対象プレイヤー。 */
  targetPlayerId?: string;
  /** copy が直前の効果を解決するために使う。 */
  abilitiesByName?: Map<AbilityName, AbilityDefinition>;
  /** copy の入れ子防止。 */
  copyDepth?: number;
};

/** アビリティ解決の記録（ログ・UI 用）。 */
export type AbilityLogEvent = {
  /** `copy` 経由なら "copy"。 */
  via: "direct" | "copy";
  /** コピー元のカード id（直接発動なら null）。 */
  sourceCardId: string | null;
  /** コピー元のアビリティ名。 */
  sourceAbility: string | null;
  /** 実際に適用した効果の種類。 */
  effectType: string;
  actorPlayerId: string;
  targetCardId: string | null;
  targetPlayerId: string | null;
  /** 発動しなかった理由（発動したなら null）。 */
  skippedReason: string | null;
};

/** カードを出した結果、ターン進行に影響する制御値。 */
export type PlayControl = {
  /** 次のプレイヤーを 1 人飛ばす。 */
  skipNext: boolean;
  /** 手番を進めない（もう一度自分の番）。 */
  extraTurn: boolean;
  /** アビリティ解決の記録（copy の skipppedReason 等）。 */
  abilityEvents: AbilityLogEvent[];
};

export function createPlayControl(): PlayControl {
  return { skipNext: false, extraTurn: false, abilityEvents: [] };
}

/** 共有インスタンス（配列を持たないので spread して使わないこと）。 */
export const NO_PLAY_CONTROL: Omit<PlayControl, "abilityEvents"> = {
  skipNext: false,
  extraTurn: false,
};
