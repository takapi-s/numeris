/**
 * ボタン操作ログのクライアント側バッファ。
 *
 * - 1 操作 = 1 `actionId`（カード選択→対象選択→プレイ は同じ id で相関させる）
 * - 20 件または 2 秒で flush。`pagehide` / `visibilitychange` は `keepalive: true`
 * - **fire-and-forget**: 失敗しても操作を止めない。1 回だけ再送し、それ以降は
 *   `dropped` に加算して握りつぶさず数える
 */

export type UiEventDraft = {
  screen: "lobby" | "room" | "game";
  controlId: string;
  actionId?: string | null;
  roomId?: number | null;
  gameId?: number | null;
  payload?: Record<string, unknown>;
  /** 無効化されていた場合の理由（押せなかった理由を残す）。 */
  disabledReason?: string | null;
};

export type UiLoggerOptions = {
  endpoint?: string;
  fetchImpl?: typeof fetch;
  batchSize?: number;
  intervalMs?: number;
  createActionId?: () => string;
};

export type UiLogger = {
  newActionId(): string;
  log(draft: UiEventDraft): void;
  flush(reason?: string): Promise<void>;
  dropped(): number;
  pending(): number;
};

export function createUiLogger(options: UiLoggerOptions = {}): UiLogger {
  const endpoint = options.endpoint ?? "/api/ui-events";
  const batchSize = options.batchSize ?? 20;
  const intervalMs = options.intervalMs ?? 2000;
  const fetchImpl = options.fetchImpl ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const createActionId =
    options.createActionId ??
    (() =>
      typeof crypto !== "undefined" && "randomUUID" in crypto
        ? crypto.randomUUID()
        : `act-${Date.now()}-${Math.random().toString(36).slice(2)}`);

  let queue: Array<Record<string, unknown>> = [];
  let timer: ReturnType<typeof setTimeout> | null = null;
  let droppedTotal = 0;
  let clientSeq = 0;

  function toWire(draft: UiEventDraft) {
    clientSeq += 1;
    const payload: Record<string, unknown> = { ...(draft.payload ?? {}) };
    if (draft.disabledReason) payload.disabledReason = draft.disabledReason;
    return {
      screen: draft.screen,
      controlId: draft.controlId,
      actionId: draft.actionId ?? null,
      roomId: draft.roomId ?? null,
      gameId: draft.gameId ?? null,
      clientSeq,
      payload,
    };
  }

  async function send(batch: Array<Record<string, unknown>>, keepalive: boolean) {
    const body = JSON.stringify({ events: batch });
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const response = await fetchImpl(endpoint, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body,
          keepalive,
        });
        if (response.ok) return true;
        // 400 は内容の問題なので再送しない（捨てる）
        if (response.status === 400) break;
      } catch {
        // ネットワーク失敗は 1 回だけ再送する
      }
    }
    droppedTotal += batch.length;
    return false;
  }

  async function flush(reason = "manual"): Promise<void> {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (queue.length === 0) return;
    const batch = queue.splice(0, batchSize);
    await send(batch, reason === "pagehide" || reason === "visibilitychange");
    if (queue.length >= batchSize) await flush(reason);
  }

  function schedule() {
    if (timer !== null) return;
    timer = setTimeout(() => {
      timer = null;
      void flush("interval");
    }, intervalMs);
  }

  function log(draft: UiEventDraft) {
    queue.push(toWire(draft));
    if (queue.length >= batchSize) {
      void flush("batch");
      return;
    }
    schedule();
  }

  return {
    newActionId: createActionId,
    log,
    flush,
    dropped: () => droppedTotal,
    pending: () => queue.length,
  };
}

/** アプリ全体で 1 つだけ使う（Next.js 風のシングルトン）。 */
let shared: UiLogger | null = null;
export function uiLogger(): UiLogger {
  if (!shared) {
    shared = createUiLogger();
    // 画面を離れる瞬間（タブを閉じる・別 URL へ）に残りを送る。
    // keepalive で送るので、遷移が先に進んでもリクエストは残る。
    if (typeof window !== "undefined") {
      const flush = () => void shared?.flush("pagehide");
      window.addEventListener("pagehide", flush);
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "hidden") flush();
      });
    }
  }
  return shared;
}
