/**
 * 勝敗判定の「理由」を返す純粋関数。ゲームの判定は変えず、**ログに残すため**に
 * なぜ勝ち／勝ちでないのかを言語化する。
 *
 * `Game.resolveHands` の判定条件（hands に配列がある人だけ／場に出して0枚）と
 * 同じ規則をここに写し、両者がずれていないことをテストで固定する。
 */

import type { GameCard, GameState } from "./GameState";

export type WinDecisionReason =
  | "not_started"
  | "still_playing"
  | "hand_empty_without_play"
  | "played_last_card"
  | "simultaneous"
  | "deadlock"
  | "player_left"
  | "winner_set";

export type WinDecision = {
  /** 判定後の status（`Game.resolveHands` と同じ規則で評価した結果）。 */
  status: "playing" | "finished" | "draw";
  winnerPlayerId: string | null;
  reason: WinDecisionReason;
  /** 判定に使った事実（ログ用）。 */
  detail: {
    actorEmptyHand: boolean;
    playedLastCard: boolean;
    emptyHandedPlayers: string[];
    missingHandPlayers: string[];
    handCounts: Record<string, number | null>;
    discardTop: string | null;
  };
};

/** `hands` にキーがある（配列の）プレイヤーか。 */
function hasHand(state: GameState, playerId: string): boolean {
  return Array.isArray(state.hands[playerId]);
}

export function decideWin(input: {
  state: GameState;
  actorPlayerId: string;
  /** 場に出した直後の手札が 0 枚だったか（出した本人のみ）。 */
  playedLastCard: boolean;
}): WinDecision {
  const { state, actorPlayerId, playedLastCard } = input;
  const order = state.turnOrder ?? [];
  const handCounts: Record<string, number | null> = {};
  for (const playerId of order) {
    handCounts[playerId] = hasHand(state, playerId) ? (state.hands[playerId] as GameCard[]).length : null;
  }
  const emptyHandedPlayers = order.filter((playerId) => hasHand(state, playerId) && handCounts[playerId] === 0);
  const missingHandPlayers = order.filter((playerId) => !hasHand(state, playerId));
  const detail = {
    actorEmptyHand: handCounts[actorPlayerId] === 0,
    playedLastCard,
    emptyHandedPlayers,
    missingHandPlayers,
    handCounts,
    discardTop: state.discardPile?.[0]?.id ?? null,
  };

  if (state.status === "finished" || state.status === "draw") {
    return { status: state.status, winnerPlayerId: state.winnerPlayerId ?? null, reason: "winner_set", detail };
  }
  if (emptyHandedPlayers.length === 0) {
    return { status: "playing", winnerPlayerId: null, reason: "still_playing", detail };
  }
  if (!playedLastCard) {
    return { status: "playing", winnerPlayerId: null, reason: "hand_empty_without_play", detail };
  }
  if (emptyHandedPlayers.length === 1) {
    return {
      status: "finished",
      winnerPlayerId: emptyHandedPlayers[0] ?? null,
      reason: "played_last_card",
      detail,
    };
  }
  return { status: "draw", winnerPlayerId: null, reason: "simultaneous", detail };
}
