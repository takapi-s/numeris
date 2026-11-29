import type { GameState, GameStatus } from "./GameState";

export type GameResultTone = "neutral" | "success" | "info" | "warning" | "danger";

/** 勝敗バッジ。Figma の WIN / LOSE / DRAW に対応する。 */
export type GameResultBadge = "WIN" | "LOSE" | "DRAW" | "PLAYING" | "NOT_STARTED";

/** 画面に渡す表示値。描画そのものはテストできないため、分岐はここに閉じ込める。 */
export type GameResultView = {
  status: GameStatus | "not_started";
  statusLabel: string;
  tone: GameResultTone;
  badge: GameResultBadge;
  /** play / draw / pass を押せるか。終了済み・未開始は false。 */
  canAct: boolean;
  isOver: boolean;
  winnerPlayerId: string | null;
  winnerDisplayName: string | null;
  isViewerWinner: boolean;
  /** 見出し（「あなたの勝ちです」など）。 */
  headline: string | null;
  detail: string | null;
  drawReason: "simultaneous" | "deadlock" | null;
  /** 終了理由。`player_left` は退出による不戦勝。 */
  finishReason: "player_left" | null;
  /** 終了後に次にやることを伝える1行。 */
  nextAction: string | null;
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

/** 手札が 0 枚のプレイヤー名。同時上がりの相手を文言に出すために使う。 */
function emptyHandNames(state: GameState, excludePlayerId: string): string[] {
  const hands = state.hands ?? {};
  return state.players
    .filter((p) => p.playerId !== excludePlayerId)
    .filter((p) => (hands[p.playerId]?.length ?? 0) === 0)
    .map((p) => p.displayName);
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
      badge: "NOT_STARTED",
      canAct: false,
      isOver: false,
      winnerPlayerId: null,
      winnerDisplayName: null,
      isViewerWinner: false,
      headline: null,
      detail: "対戦相手が揃ったら開始してください。",
      drawReason: null,
      finishReason: null,
      nextAction: null,
    };
  }

  const normalized = normalize(state);
  const status = normalized.status;
  const winnerPlayerId = status === "finished" ? normalized.winnerPlayerId : null;
  const winnerDisplayName = displayNameOf(normalized, winnerPlayerId);
  const isViewerWinner = Boolean(winnerPlayerId) && winnerPlayerId === viewerPlayerId;
  const finishReason = normalized.finishReason === "player_left" ? "player_left" : null;

  if (status === "finished") {
    // 退出による不戦勝は「誰が抜けたか」を出して、勝ちの理由を分かるようにする。
    if (finishReason === "player_left") {
      const leftName = normalized.lastLeft?.displayName ?? "プレイヤー";
      const headline = isViewerWinner
        ? `${leftName} さんが退出したため、あなたの勝ちです`
        : winnerDisplayName
          ? `${winnerDisplayName} さんの勝ちです`
          : "対戦が終了しました";
      const detail = isViewerWinner
        ? `${leftName} さんが退出しました。残った人の不戦勝でゲームは終了しました。`
        : winnerDisplayName
          ? `${leftName} さんが退出しました。${winnerDisplayName} さんの不戦勝です。`
          : `${leftName} さんが退出しました。残った人の不戦勝でゲームは終了しました。`;
      return {
        status,
        statusLabel: STATUS_LABEL[status],
        tone: STATUS_TONE[status],
        badge: isViewerWinner ? "WIN" : "LOSE",
        canAct: false,
        isOver: true,
        winnerPlayerId,
        winnerDisplayName,
        isViewerWinner,
        headline,
        detail,
        drawReason: null,
        finishReason,
        nextAction: "ルームに戻ると、もう一度対戦を始められます。",
      };
    }

    // 勝者IDがあっても players に居ない（退出など）ことがあるので、名前解決できない場合を分ける。
    const headline = isViewerWinner
      ? "あなたの勝ちです"
      : winnerDisplayName
        ? `${winnerDisplayName} さんの勝ちです`
        : "対戦が終了しました";
    const detail = winnerDisplayName
      ? isViewerWinner
        ? "手札が0枚になりました。ほかのプレイヤーより先に上がりです。"
        : "手札が0枚になった人が勝ちです。次の対戦に挑戦できます。"
      : "勝者を名前で特定できませんでした。";
    return {
      status,
      statusLabel: STATUS_LABEL[status],
      tone: STATUS_TONE[status],
      badge: isViewerWinner ? "WIN" : "LOSE",
      canAct: false,
      isOver: true,
      winnerPlayerId,
      winnerDisplayName,
      isViewerWinner,
      headline,
      detail,
      drawReason: null,
      finishReason: null,
      nextAction: "ルームに戻ると、もう一度対戦を始められます。",
    };
  }

  if (status === "draw") {
    const reason: "simultaneous" | "deadlock" =
      normalized.drawReason === "deadlock" ? "deadlock" : "simultaneous";

    if (reason === "simultaneous") {
      const others = emptyHandNames(normalized, viewerPlayerId);
      const partners = others.length ? others.join("さんと") : "ほかのプレイヤー";
      return {
        status,
        statusLabel: STATUS_LABEL[status],
        tone: STATUS_TONE[status],
        badge: "DRAW",
        canAct: false,
        isOver: true,
        winnerPlayerId: null,
        winnerDisplayName: null,
        isViewerWinner: false,
        headline: "同時上がりで引き分け",
        detail: `あなたと${partners}さんが同じタイミングで手札0枚になりました。勝者は決まりません。`,
        drawReason: reason,
        finishReason: null,
        nextAction: "勝者は出ません。ルームに戻って次の対戦を始めてください。",
      };
    }

    return {
      status,
      statusLabel: STATUS_LABEL[status],
      tone: STATUS_TONE[status],
      badge: "DRAW",
      canAct: false,
      isOver: true,
      winnerPlayerId: null,
      winnerDisplayName: null,
      isViewerWinner: false,
      headline: "これ以上進めないため引き分け",
      detail: "全員が出せるカードを持たず、山札も捨て札も空でした。1周した時点で終了しました。",
      drawReason: reason,
      finishReason: null,
      nextAction: "勝者は出ません。ルームに戻って次の対戦を始めてください。",
    };
  }

  return {
    status,
    statusLabel: STATUS_LABEL[status],
    tone: STATUS_TONE[status],
    badge: "PLAYING",
    canAct: true,
    isOver: false,
    winnerPlayerId: null,
    winnerDisplayName: null,
    isViewerWinner: false,
    headline: null,
    detail: null,
    drawReason: null,
    finishReason: null,
    nextAction: null,
  };
}
