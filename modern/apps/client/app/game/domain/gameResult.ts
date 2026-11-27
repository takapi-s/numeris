import type { GameState, GameStatus } from "./GameState";

export type GameResultTone = "neutral" | "success" | "info" | "warning" | "danger";

/** 画面に渡す表示値。描画そのものはテストできないため、分岐はここに閉じ込める。 */
export type GameResultView = {
  status: GameStatus | "not_started";
  statusLabel: string;
  tone: GameResultTone;
  /** play / draw / pass を押せるか。終了済み・未開始は false。 */
  canAct: boolean;
  isOver: boolean;
  winnerPlayerId: string | null;
  winnerDisplayName: string | null;
  isViewerWinner: boolean;
  headline: string | null;
  detail: string | null;
};

const STATUS_LABEL: Record<GameStatus, string> = {
  playing: "進行中",
  finished: "終了",
  draw: "引き分け",
};

const STATUS_TONE: Record<GameStatus, GameResultTone> = {
  playing: "info",
  finished: "success",
  draw: "neutral",
};

/**
 * `Game.normalizeState` と同じ補完。古い JSONB 行には status / winnerPlayerId が無い。
 */
function normalize(state: GameState): GameState {
  const legacy = state as GameState & { status?: GameStatus; winnerPlayerId?: string | null };
  legacy.status ??= "playing";
  legacy.winnerPlayerId ??= null;
  return legacy;
}

function displayNameOf(state: GameState, playerId: string | null): string | null {
  if (!playerId) return null;
  return state.players.find((p) => p.playerId === playerId)?.displayName ?? null;
}

export function describeGameResult(
  state: GameState | null | undefined,
  viewerPlayerId: string,
): GameResultView {
  if (!state) {
    return {
      status: "not_started",
      statusLabel: "未開始",
      tone: "warning",
      canAct: false,
      isOver: false,
      winnerPlayerId: null,
      winnerDisplayName: null,
      isViewerWinner: false,
      headline: null,
      detail: "Start でゲームを開始します。",
    };
  }

  const normalized = normalize(state);
  const status = normalized.status;
  const winnerPlayerId = status === "finished" ? normalized.winnerPlayerId : null;
  const winnerDisplayName = displayNameOf(normalized, winnerPlayerId);
  const isViewerWinner = Boolean(winnerPlayerId) && winnerPlayerId === viewerPlayerId;

  if (status === "finished") {
    // 勝者IDがあっても players に居ない（退出など）ことがあるので、名前解決できない場合を分ける。
    const headline = winnerDisplayName ? `勝者: ${winnerDisplayName}` : "ゲーム終了";
    const detail = winnerDisplayName
      ? isViewerWinner
        ? "あなたの勝ちです。"
        : `${winnerDisplayName} の勝ちです。`
      : "勝者を名前で特定できませんでした。";
    return {
      status,
      statusLabel: STATUS_LABEL[status],
      tone: STATUS_TONE[status],
      canAct: false,
      isOver: true,
      winnerPlayerId,
      winnerDisplayName,
      isViewerWinner,
      headline,
      detail,
    };
  }

  if (status === "draw") {
    const drawDetail =
      normalized.drawReason === "simultaneous"
        ? "全員が同時に上がりました。"
        : normalized.drawReason === "deadlock"
          ? "山札も捨て札も尽きて、誰もカードを出せなくなりました。"
          : "引き分けです。";
    return {
      status,
      statusLabel: STATUS_LABEL[status],
      tone: STATUS_TONE[status],
      canAct: false,
      isOver: true,
      winnerPlayerId: null,
      winnerDisplayName: null,
      isViewerWinner: false,
      headline: "引き分け",
      detail: drawDetail,
    };
  }

  return {
    status,
    statusLabel: STATUS_LABEL[status],
    tone: STATUS_TONE[status],
    canAct: true,
    isOver: false,
    winnerPlayerId: null,
    winnerDisplayName: null,
    isViewerWinner: false,
    headline: null,
    detail: null,
  };
}
