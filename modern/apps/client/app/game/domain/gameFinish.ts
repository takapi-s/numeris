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
  /** `game_finished` を記録し、ルームを finished にすべきか。 */
  shouldRecordFinish: boolean;
  roomStatus: "finished" | null;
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
    roomStatus: "finished",
    payload: {
      status: nextStatus,
      winnerPlayerId: next.winnerPlayerId ?? null,
      drawReason: next.drawReason ?? null,
      reason: next.finishReason === "player_left" ? "player_left" : null,
    },
  };
}
