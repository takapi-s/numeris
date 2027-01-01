import { drawOneCard } from "../domain/drawPile";
import type { GameCard, GameState } from "../domain/GameState";
import type {
  AbilityContext,
  AbilityDefinition,
  AbilityEffect,
  PlayControl,
  TraitEffect,
} from "./AbilityTypes";
import { createPlayControl } from "./AbilityTypes";

export type { AbilityContext };

/** copy の入れ子を 1 段までに制限する（無限ループ防止）。 */
const MAX_COPY_DEPTH = 1;

/** 実装済みの効果タイプ。ここに無いものが渡されたら開発時に検知する。 */
const IMPLEMENTED_EFFECT_TYPES = new Set<string>([
  "skipNext",
  "reverseTurnOrder",
  "draw",
  "extraTurn",
  "chainSameNumber",
  "refreshOwnHand",
  "discardThenDraw",
  "perfectMatch",
  "drawIfFewCards",
  "passAllHandsToNext",
  "copyPreviousOnPlay",
  "tradeWithNext",
  "discardOwnCard",
  "giveCardToTarget",
  "transformOwnCardAbility",
]);

function handOf(state: GameState, playerId: string): GameCard[] {
  const existing = state.hands[playerId];
  if (existing) return existing;
  const created: GameCard[] = [];
  state.hands[playerId] = created;
  return created;
}

function nextPlayerId(state: GameState): string {
  const idx = state.turnOrder.indexOf(state.currentTurnPlayerId);
  const nextIdx = (idx + state.direction + state.turnOrder.length) % state.turnOrder.length;
  return state.turnOrder[nextIdx] as string;
}

function drawCards(state: GameState, playerId: string, n: number) {
  if (n <= 0) return;
  const hand = handOf(state, playerId);
  for (let i = 0; i < n; i++) {
    // 通常ドローと同じ規則（山札切れ→捨て札を再利用）。引けなければそこで止まる。
    const card = drawOneCard(state);
    if (!card) break;
    hand.push(card);
  }
}

/** 手札から 1 枚取り出す。見つからなければ null。 */
function takeFromHand(state: GameState, playerId: string, cardId: string): GameCard | null {
  const hand = state.hands[playerId] ?? [];
  const idx = hand.findIndex((c) => c.id === cardId);
  if (idx < 0) return null;
  const [card] = hand.splice(idx, 1);
  return card ?? null;
}

/** 捨て札の一番上を変えないよう、捨て札の末尾に積む。 */
function pushToDiscardBottom(state: GameState, cards: GameCard[]) {
  if (!cards.length) return;
  state.discardPile.push(...cards);
}

function warnUnimplemented(effect: unknown) {
  const type = (effect as { type?: unknown } | null)?.type;
  if (typeof import.meta !== "undefined" && import.meta.env?.DEV) {
    console.warn(`[ability] unimplemented effect type: ${String(type)}`);
  }
}

/**
 * 実装されていない効果タイプを集める。テストと開発時の検証で使う。
 * 本番の利用者には影響を与えない（ログのみ）。
 */
export function findUnimplementedEffects(abilities: AbilityDefinition[]): string[] {
  const unknown = new Set<string>();
  for (const ability of abilities) {
    for (const effect of ability.onPlayEffects ?? []) {
      if (!IMPLEMENTED_EFFECT_TYPES.has(effect.type)) unknown.add(effect.type);
    }
    for (const trait of ability.traitEffects ?? []) {
      if (trait.type === "onTurnStart" && !IMPLEMENTED_EFFECT_TYPES.has(trait.effect.type)) {
        unknown.add(trait.effect.type);
      }
    }
  }
  return [...unknown];
}

/**
 * 単体の効果を状態へ適用する。
 * ターン進行に影響する効果（skipNext / extraTurn / copy）は applyOnPlay 側で扱う。
 */
export function applyEffect(state: GameState, effect: AbilityEffect, ctx: AbilityContext): void {
  switch (effect.type) {
    case "reverseTurnOrder": {
      state.direction = (state.direction * -1) as 1 | -1;
      return;
    }
    case "draw": {
      if (effect.n <= 0) return;
      if (effect.target === "self") {
        drawCards(state, ctx.actorPlayerId, effect.n);
        return;
      }
      if (effect.target === "next") {
        drawCards(state, nextPlayerId(state), effect.n);
        return;
      }
      for (const pid of state.turnOrder) {
        if (pid === ctx.actorPlayerId) continue;
        drawCards(state, pid, effect.n);
      }
      return;
    }
    case "chainSameNumber": {
      const number = ctx.playedCard?.number;
      if (number === undefined) return;
      const hand = handOf(state, ctx.actorPlayerId);
      const kept: GameCard[] = [];
      const discarded: GameCard[] = [];
      for (const card of hand) {
        if (card.number === number) discarded.push(card);
        else kept.push(card);
      }
      state.hands[ctx.actorPlayerId] = kept;
      pushToDiscardBottom(state, discarded);
      return;
    }
    case "refreshOwnHand": {
      const hand = handOf(state, ctx.actorPlayerId);
      const count = hand.length;
      pushToDiscardBottom(state, hand.slice());
      state.hands[ctx.actorPlayerId] = [];
      drawCards(state, ctx.actorPlayerId, count);
      return;
    }
    case "discardThenDraw": {
      const hand = handOf(state, ctx.actorPlayerId);
      const count = Math.min(Math.max(effect.discardN, 0), hand.length);
      const discarded = hand.splice(0, count);
      pushToDiscardBottom(state, discarded);
      drawCards(state, ctx.actorPlayerId, effect.drawN);
      return;
    }
    case "perfectMatch": {
      const previous = state.discardPile[1] ?? null;
      const played = ctx.playedCard ?? null;
      const matched = Boolean(
        previous && played && previous.color === played.color && previous.number === played.number,
      );
      if (matched) {
        const hand = handOf(state, ctx.actorPlayerId);
        const count = Math.min(Math.max(effect.matchDiscardN, 0), hand.length);
        pushToDiscardBottom(state, hand.splice(0, count));
      } else {
        drawCards(state, ctx.actorPlayerId, effect.mismatchDrawN);
      }
      return;
    }
    case "drawIfFewCards": {
      if (effect.n <= 0) return;
      if (effect.target === "self") {
        if (handOf(state, ctx.actorPlayerId).length <= effect.threshold) {
          drawCards(state, ctx.actorPlayerId, effect.n);
        }
        return;
      }
      for (const pid of state.turnOrder) {
        if (handOf(state, pid).length <= effect.threshold) drawCards(state, pid, effect.n);
      }
      return;
    }
    case "passAllHandsToNext": {
      const order = state.turnOrder;
      if (order.length < 2) return;
      const snapshot = new Map(order.map((pid) => [pid, handOf(state, pid).slice()]));
      for (const pid of order) {
        const idx = order.indexOf(pid);
        const nextIdx = (idx + state.direction + order.length) % order.length;
        const target = order[nextIdx] as string;
        state.hands[target] = (snapshot.get(pid) ?? []).slice();
      }
      return;
    }
    case "tradeWithNext": {
      if (state.turnOrder.length < 2) return;
      const next = nextPlayerId(state);
      if (next === ctx.actorPlayerId) return;
      const mine = handOf(state, ctx.actorPlayerId).slice();
      const theirs = handOf(state, next).slice();
      state.hands[ctx.actorPlayerId] = theirs;
      state.hands[next] = mine;
      return;
    }
    case "discardOwnCard": {
      if (!ctx.targetCardId) throw new Error("捨てるカードを選んでください。");
      const card = takeFromHand(state, ctx.actorPlayerId, ctx.targetCardId);
      if (!card) throw new Error("そのカードは手札にありません。");
      pushToDiscardBottom(state, [card]);
      return;
    }
    case "giveCardToTarget": {
      if (!ctx.targetCardId || !ctx.targetPlayerId) {
        throw new Error("渡す相手とカードを選んでください。");
      }
      if (ctx.targetPlayerId === ctx.actorPlayerId) throw new Error("自分には渡せません。");
      if (!state.hands[ctx.targetPlayerId]) throw new Error("渡す相手が見つかりません。");
      const card = takeFromHand(state, ctx.actorPlayerId, ctx.targetCardId);
      if (!card) throw new Error("そのカードは手札にありません。");
      handOf(state, ctx.targetPlayerId).push(card);
      return;
    }
    case "transformOwnCardAbility": {
      if (!ctx.targetCardId) throw new Error("変えるカードを選んでください。");
      const card = handOf(state, ctx.actorPlayerId).find((c) => c.id === ctx.targetCardId);
      if (!card) throw new Error("そのカードは手札にありません。");
      card.abilityName = effect.to;
      return;
    }
    // ターン進行に関わる効果は applyOnPlay が制御値として扱う。
    case "skipNext":
    case "extraTurn":
    case "copyPreviousOnPlay":
      return;
    default: {
      warnUnimplemented(effect);
      return;
    }
  }
}

/**
 * カードを出したときの効果をまとめて適用し、ターン進行の制御値を返す。
 * skipNext / extraTurn は状態を直接いじらず、呼び出し側（Game.playCard）が解釈する。
 */
/** 盤面を変える効果（ログに残す）。skipNext / extraTurn は制御フラグなので除く。 */
const RECORDABLE_EFFECTS = new Set<string>([
  "reverseTurnOrder",
  "draw",
  "chainSameNumber",
  "refreshOwnHand",
  "discardThenDraw",
  "perfectMatch",
  "drawIfFewCards",
  "passAllHandsToNext",
  "tradeWithNext",
  "discardOwnCard",
  "giveCardToTarget",
  "transformOwnCardAbility",
]);

export function applyOnPlay(
  state: GameState,
  ability: AbilityDefinition | null,
  ctx: AbilityContext,
): PlayControl {
  const control: PlayControl = createPlayControl();
  const effects = ability?.onPlayEffects ?? [];
  for (const effect of effects) {
    // copy は内部で自分の記録を積む（入れ子やスキップ理由を持つ）。
    if (effect.type === "copyPreviousOnPlay") {
      applyOnPlayEffect(state, effect, ctx, control);
      continue;
    }
    try {
      applyOnPlayEffect(state, effect, ctx, control);
      if (RECORDABLE_EFFECTS.has(effect.type)) {
        control.abilityEvents.push({
          via: "direct",
          sourceCardId: null,
          sourceAbility: ability?.name ?? null,
          effectType: effect.type,
          actorPlayerId: ctx.actorPlayerId,
          targetCardId: ctx.targetCardId ?? null,
          targetPlayerId: ctx.targetPlayerId ?? null,
          skippedReason: null,
        });
      }
    } catch (error) {
      // ルール違反は従来どおり呼び出し側（400 変換）へ投げる。
      throw error;
    }
  }
  return control;
}

function applyOnPlayEffect(
  state: GameState,
  effect: AbilityEffect,
  ctx: AbilityContext,
  control: PlayControl,
): void {
  switch (effect.type) {
    case "skipNext": {
      control.skipNext = true;
      return;
    }
    case "extraTurn": {
      control.extraTurn = true;
      return;
    }
    case "copyPreviousOnPlay": {
      const previous = state.discardPile[1] ?? null;
      const previousAbilityName = previous?.abilityName ?? null;
      const sourceCardId = previous?.id ?? null;
      const depth = ctx.copyDepth ?? 0;

      const record = (effectType: string, skippedReason: string | null) => {
        control.abilityEvents.push({
          via: "copy",
          sourceCardId,
          sourceAbility: previousAbilityName,
          effectType,
          actorPlayerId: ctx.actorPlayerId,
          targetCardId: ctx.targetCardId ?? null,
          targetPlayerId: ctx.targetPlayerId ?? null,
          skippedReason,
        });
      };

      if (depth >= MAX_COPY_DEPTH) {
        record("copyPreviousOnPlay", "copy_depth_exceeded");
        return;
      }
      if (!previousAbilityName) {
        record("copyPreviousOnPlay", "no_previous_card");
        return;
      }
      const copied = ctx.abilitiesByName?.get(previousAbilityName) ?? null;
      if (!copied) {
        record("copyPreviousOnPlay", "source_ability_not_found");
        return;
      }

      // 対象は「コピーした本人」が選び直したものを使う（actor は付け替えない。
      // innerCtx.actorPlayerId はコピーした本人のままなので、他人の手札は触れない）。
      const innerCtx: AbilityContext = { ...ctx, copyDepth: depth + 1 };
      for (const inner of copied.onPlayEffects ?? []) {
        // copy の入れ子は 1 段まで（copy を copy しない）。
        if (inner.type === "copyPreviousOnPlay") {
          record(inner.type, "nested_copy");
          continue;
        }
        try {
          applyOnPlayEffect(state, inner, innerCtx, control);
          record(inner.type, null);
        } catch (error) {
          // 対象の不足・不正で play 全体を巻き戻さない。理由を残して次へ。
          const message = error instanceof Error ? error.message : String(error);
          record(inner.type, message);
        }
      }
      return;
    }
    default: {
      applyEffect(state, effect, ctx);
      return;
    }
  }
}

export function canPlayWithTraits(
  baseCanPlay: boolean,
  traitEffects: TraitEffect[] | null | undefined,
): boolean {
  if (!traitEffects?.length) return baseCanPlay;
  for (const t of traitEffects) {
    if (t.type === "canPlayOverride" && t.value === "always") return true;
  }
  return baseCanPlay;
}

export function applyTraitsOnTurnStart(
  state: GameState,
  abilitiesByName: Map<string, AbilityDefinition>,
): void {
  const pid = state.currentTurnPlayerId;
  const hand = state.hands[pid] ?? [];
  for (const card of hand) {
    const abilityName = card.abilityName ?? null;
    if (!abilityName) continue;
    const ability = abilitiesByName.get(abilityName);
    if (!ability?.traitEffects?.length) continue;
    for (const t of ability.traitEffects) {
      if (t.type !== "onTurnStart") continue;
      const traitKey = `${pid}:${card.id}:${ability.name}:onTurnStart`;
      const lastAppliedTurn = state.appliedTraits[traitKey];
      if (t.oncePerTurn && lastAppliedTurn === state.turnNumber) continue;
      applyEffect(state, t.effect, { actorPlayerId: pid });
      state.appliedTraits[traitKey] = state.turnNumber;
    }
  }
}
