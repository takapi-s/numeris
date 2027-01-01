import type { GameState, GameStatus } from "./GameState";

/**
 * 古い JSONB 行には status が無いため、`Game.normalizeState` と同じ補完をする。
 */
function statusOf(state: GameState | null | undefined): GameStatus | null {
  if (!state) return null;
  return state.status ?? "playing";
}

/** 終了済み（勝者確定 or 引き分け）の state か。intent を捨てる判断に使う。 */
export function isGameOverState(state: GameState | null | undefined): boolean {
  const status = statusOf(state);
  return status !== null && status !== "playing";
}

export type GameFinishPlan = {
  /** `game_finished` を記録し、ルームを待機へ戻すべきか。 */
  shouldRecordFinish: boolean;
  /** 終了後は待機（`waiting`）に戻す。同じメンバーで続けて遊べるようにするため。 */
  roomStatus: "waiting" | null;
  payload: {
    status: GameStatus;
    winnerPlayerId: string | null;
    drawReason: string | null;
    /** 終了理由。`player_left` は退出による不戦勝。通常の上がりは null。 */
    reason: "player_left" | null;
  } | null;
};

/**
 * 1 回の intent 適用で「たった今 終了した」かを判定する。
 * 既に終了していた場合は何も記録しない（幻イベントを防ぐ）。
 */
export function planGameFinish(
  previous: GameState | null | undefined,
  next: GameState,
): GameFinishPlan {
  const previousStatus = statusOf(previous);
  const nextStatus = next.status ?? "playing";

  if (previousStatus !== null && previousStatus !== "playing") {
    return { shouldRecordFinish: false, roomStatus: null, payload: null };
  }
  if (nextStatus === "playing") {
    return { shouldRecordFinish: false, roomStatus: null, payload: null };
  }

  return {
    shouldRecordFinish: true,
    roomStatus: "waiting",
    payload: {
      status: nextStatus,
      winnerPlayerId: next.winnerPlayerId ?? null,
      drawReason: next.drawReason ?? null,
      reason: next.finishReason === "player_left" ? "player_left" : null,
    },
  };
}

/**
 * 変更前の状態の写し（`planGameFinish` の比較用）。
 *
 * `Game` は渡された state を**その場で**書き換える（`Game.from(row.state)` の後は
 * `row.state` も同じオブジェクト）。そのまま `planGameFinish(previousState, nextState)`
 * に渡すと両方が終了後の状態になり、「たった今 終了した」を検出できず
 * `game_finished` も通算成績の加算も走らない。判定に要る項目だけを先に写し取る。
 */
export function snapshotForFinish(state: GameState): GameState {
  return { ...state };
}

export type FinishStatsPlan = {
  /** 対戦数（`games_played`）を +1 するプレイヤー。そのゲームの参加者全員。 */
  participantIds: string[];
  /** 勝ち数（`wins`）を +1 するプレイヤー。引き分け・勝者不明なら null。 */
  winnerPlayerId: string | null;
};

/**
 * ゲーム終了時に加算する対象。`game_finished` を記録したときだけ 1 回呼ぶ
 * （`planGameFinish` が「たった今 終了した」と判定した場合に限る）。
 *
 * - 勝者: `wins` と `games_played` を +1
 * - 参加者全員: `games_played` を +1
 * - 引き分け（同時上がり・デッドロック）: `wins` は据え置き
 * - 退出による不戦勝: `status` が `finished` で勝者が残った人なので、その人に +1
 */
export function planFinishStats(next: GameState): FinishStatsPlan {
  const participantIds = Array.from(new Set((next.players ?? []).map((p) => p.playerId)));
  const winnerPlayerId =
    (next.status ?? "playing") === "finished" ? (next.winnerPlayerId ?? null) : null;
  return {
    participantIds,
    // 退出して players に残っていない勝者を加算対象にしない（FK で落ちる）。
    winnerPlayerId:
      winnerPlayerId && participantIds.includes(winnerPlayerId) ? winnerPlayerId : null,
  };
}
