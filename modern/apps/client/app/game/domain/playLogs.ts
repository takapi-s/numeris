/**
 * 1 回の操作（draw / pass / play）で `game_events` に書く行を組み立てる純粋関数。
 *
 * - DB に触らない（テストはこの関数だけで検証できる）
 * - `seq` は**試合内の連番**（呼び出し側が同じ gameId の既存最大 seq + 1 を渡す）
 * - payload は 2KB を超えたら詳細を落として `truncated: true` を残す
 * - 1 試合 1,000 行まで書く。超えた分は書かないが、**落ちたことを記録**する
 *   （呼び出し側が `log_truncated` を ui_events に残す）
 * - 書き込み直前に `assertNoForbiddenKeys` で秘密キーを弾く
 */

import type { AbilityLogEvent } from "../abilities/AbilityTypes";
import { assertNoForbiddenKeys } from "./gameLog";
import type { GameState } from "./GameState";
import { decideWin } from "./winDecision";

export const MAX_EVENTS_PER_GAME = 1000;
export const MAX_PAYLOAD_BYTES = 2048;

export type PlayLogType =
  | "card_drawn"
  | "turn_passed"
  | "card_played"
  | "ability_triggered"
  | "target_selected"
  | "card_given"
  | "card_discarded"
  | "win_checked"
  | "win_declined";

export type PlayLogRow = { type: PlayLogType; payload: Record<string, unknown> };

export type PlayIntentLog =
  | { type: "draw" }
  | { type: "pass" }
  | {
      type: "play";
      cardId: string;
      targetCardId?: string | null;
      targetPlayerId?: string | null;
    };

export type PlayLogInput = {
  previousState: GameState;
  nextState: GameState;
  actorPlayerId: string;
  intent: PlayIntentLog;
  /** 同一 gameId の既存最大 seq + 1。 */
  seqStart: number;
  /** 200 行上限までの残り枠。 */
  remaining?: number;
  /** クライアントと同じ操作 ID（ui_events と突合する）。 */
  actionId?: string | null;
  /** E2E の操作なら true（実ユーザーと区別し、掃除を確実にする）。 */
  e2e?: boolean;
};

function handCount(state: GameState, playerId: string): number | null {
  const hand = state.hands[playerId];
  return Array.isArray(hand) ? hand.length : null;
}

/** JSON のバイト数（UTF-8）。 */
function payloadBytes(payload: Record<string, unknown>): number {
  return new TextEncoder().encode(JSON.stringify(payload)).length;
}

/** 2KB を超えた payload を切り詰める（捨てたことが分かるように印を残す）。 */
function fitPayload(payload: Record<string, unknown>): Record<string, unknown> {
  if (payloadBytes(payload) <= MAX_PAYLOAD_BYTES) return payload;

  const trimmed: Record<string, unknown> = { ...payload, truncated: true };
  if (Array.isArray(trimmed.abilityEvents)) {
    const events = trimmed.abilityEvents as AbilityLogEvent[];
    trimmed.abilityEvents = events.map((event) => ({
      via: event.via,
      effectType: event.effectType,
      skippedReason: event.skippedReason,
    }));
    trimmed.abilityEventsOmitted = events.length;
  }
  if (typeof trimmed.detail === "object" && trimmed.detail !== null) {
    trimmed.detail = { omitted: true };
  }
  if (typeof trimmed.reason === "string" && trimmed.reason.length > 200) {
    trimmed.reason = `${trimmed.reason.slice(0, 200)}…`;
  }
  return trimmed;
}

export function buildPlayLogs(input: PlayLogInput): PlayLogRow[] {
  const { previousState, nextState, actorPlayerId, intent } = input;
  const rows: PlayLogRow[] = [];
  let seq = input.seqStart;
  const limit = input.remaining ?? MAX_EVENTS_PER_GAME;

  const push = (type: PlayLogType, payload: Record<string, unknown>) => {
    if (rows.length >= limit) return false;
    const withSeq = fitPayload({
      ...payload,
      seq,
      actionId: input.actionId ?? null,
      ...(input.e2e ? { e2e: true } : {}),
    });
    assertNoForbiddenKeys(withSeq);
    rows.push({ type, payload: withSeq });
    seq += 1;
    return true;
  };

  const before = handCount(previousState, actorPlayerId);
  const after = handCount(nextState, actorPlayerId);

  if (intent.type === "draw") {
    push("card_drawn", { actorPlayerId, handCountBefore: before, handCountAfter: after });
    return rows;
  }
  if (intent.type === "pass") {
    push("turn_passed", { actorPlayerId, turnNumber: nextState.turnNumber });
    return rows;
  }

  // --- play ---
  const abilityEvents = nextState.lastAbilityEvents ?? [];
  const applied = abilityEvents.filter((event) => event.skippedReason === null);

  push("card_played", {
    actorPlayerId,
    cardId: intent.cardId,
    targetCardId: intent.targetCardId ?? null,
    targetPlayerId: intent.targetPlayerId ?? null,
    handCountBefore: before,
    handCountAfter: after,
    turnNumber: nextState.turnNumber,
    discardTop: nextState.discardPile?.[0]?.id ?? null,
    abilityEvents,
  });

  if (intent.targetCardId || intent.targetPlayerId) {
    push("target_selected", {
      actorPlayerId,
      targetCardId: intent.targetCardId ?? null,
      targetPlayerId: intent.targetPlayerId ?? null,
      cardId: intent.cardId,
    });
  }

  for (const event of abilityEvents) {
    push("ability_triggered", {
      actorPlayerId,
      via: event.via,
      sourceCardId: event.sourceCardId,
      sourceAbility: event.sourceAbility,
      effectType: event.effectType,
      targetCardId: event.targetCardId,
      targetPlayerId: event.targetPlayerId,
      skippedReason: event.skippedReason,
    });
  }

  for (const event of applied) {
    if (event.effectType === "giveCardToTarget") {
      push("card_given", {
        actorPlayerId,
        cardId: event.targetCardId,
        targetPlayerId: event.targetPlayerId,
        handCountBefore: before,
        handCountAfter: after,
      });
    } else if (event.effectType === "discardOwnCard" || event.effectType === "transformOwnCardAbility") {
      push("card_discarded", {
        actorPlayerId,
        cardId: event.targetCardId,
        handCountBefore: before,
        handCountAfter: after,
      });
    }
  }

  // --- 勝敗判定（手札0で勝ち。効果で0枚でも勝ち） ---
  // 判定直後は status が既に finished になっているため、理由を取り直す目的で
  // 「未決着」として同じ規則で評価する（判定ロジック自体は変更しない）。
  const decision = decideWin({
    state: { ...nextState, status: "playing", winnerPlayerId: null },
    actorPlayerId,
    playedLastCard: nextState.lastPlay?.playedLastCard ?? false,
  });
  push(decision.status === "playing" ? "win_declined" : "win_checked", {
    actorPlayerId,
    status: decision.status,
    winnerPlayerId: decision.winnerPlayerId,
    reason: decision.reason,
    handCountBefore: before,
    handCountAfter: after,
    detail: decision.detail,
  });

  return rows;
}
