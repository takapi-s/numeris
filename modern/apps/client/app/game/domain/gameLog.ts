/**
 * デバッグ用の行動ログ（`game_events.payload`）を組み立てる純粋関数。
 *
 * - 個人情報・秘密は入れない（playerId / displayName / カードID / 枚数まで）
 * - `seq` は 1 試合の中で増える連番（クライアントの actionId と突合する）
 * - 勝敗は `winDecision` の理由を必ず添える（なぜ勝ち／勝ちでないか）
 */

import type { GameState } from "./GameState";
import type { WinDecision } from "./winDecision";

export type GameLogEventName =
  | "card_played"
  | "card_drawn"
  | "turn_passed"
  | "ability_triggered"
  | "target_selected"
  | "card_given"
  | "card_discarded"
  | "win_checked"
  | "win_declined"
  | "game_finished";

export type GameLogPayload = {
  seq: number;
  type: GameLogEventName;
  actorPlayerId: string | null;
  targetPlayerId: string | null;
  targetCardId: string | null;
  cardId: string | null;
  turnNumber: number;
  handCountBefore: number | null;
  handCountAfter: number | null;
  discardTop: string | null;
  deckCount: number;
  actionId: string | null;
  reason: string | null;
};

export type GameLogInput = {
  seq: number;
  type: GameLogEventName;
  state: GameState;
  actorPlayerId?: string | null;
  targetPlayerId?: string | null;
  targetCardId?: string | null;
  cardId?: string | null;
  handCountBefore?: number | null;
  handCountAfter?: number | null;
  actionId?: string | null;
  reason?: string | null;
  decision?: WinDecision | null;
};

export function buildGameLogPayload(input: GameLogInput): GameLogPayload {
  const actor = input.actorPlayerId ?? null;
  const handAfter =
    input.handCountAfter ??
    (actor !== null && Array.isArray(input.state.hands[actor])
      ? (input.state.hands[actor] as unknown[]).length
      : null);

  return {
    seq: input.seq,
    type: input.type,
    actorPlayerId: actor,
    targetPlayerId: input.targetPlayerId ?? null,
    targetCardId: input.targetCardId ?? null,
    cardId: input.cardId ?? null,
    turnNumber: input.state.turnNumber ?? 0,
    handCountBefore: input.handCountBefore ?? null,
    handCountAfter: handAfter,
    discardTop: input.state.discardPile?.[0]?.id ?? null,
    deckCount: input.state.deck?.length ?? 0,
    actionId: input.actionId ?? null,
    reason: input.reason ?? (input.decision ? input.decision.reason : null),
  };
}

/** ログに残してはいけないキー（誤って payload に入れないための一覧）。 */
export const FORBIDDEN_LOG_KEYS = ["email", "password", "token", "cookie", "secret", "ip"] as const;

/** payload に禁止キーが無いことを検査する（開発時・テスト用）。 */
export function assertNoForbiddenKeys(payload: Record<string, unknown>): void {
  for (const key of Object.keys(payload)) {
    if ((FORBIDDEN_LOG_KEYS as readonly string[]).includes(key.toLowerCase())) {
      throw new Error(`ログに含めてはいけないキーです: ${key}`);
    }
  }
}
