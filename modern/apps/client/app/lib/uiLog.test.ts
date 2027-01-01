import { describe, expect, it, vi } from "vitest";
import { createUiLogger } from "./uiLog";

function fakeFetch(statuses: number[]) {
  let index = 0;
  const calls: Array<{ url: string; body: unknown; keepalive?: boolean }> = [];
  const impl = (async (url: string, init: RequestInit) => {
    calls.push({
      url: String(url),
      body: JSON.parse(String(init.body)),
      keepalive: init.keepalive,
    });
    const status = statuses[index] ?? 200;
    index += 1;
    return { ok: status >= 200 && status < 300, status } as Response;
  }) as unknown as typeof fetch;
  return { impl, calls };
}

const draft = (controlId: string) => ({ screen: "game" as const, controlId });

describe("createUiLogger", () => {
  it("actionId を操作ごとに発行する（重複しない）", () => {
    const logger = createUiLogger({ createActionId: (() => {
      let n = 0;
      return () => `act-${++n}`;
    })() });
    expect(logger.newActionId()).not.toBe(logger.newActionId());
  });

  it("20件たまると自動で flush する", async () => {
    const { impl, calls } = fakeFetch([200]);
    const logger = createUiLogger({ fetchImpl: impl, intervalMs: 60000 });
    for (let i = 0; i < 20; i += 1) logger.log(draft("draw"));
    await Promise.resolve();
    expect(calls).toHaveLength(1);
    expect((calls[0].body as { events: unknown[] }).events).toHaveLength(20);
    expect(logger.pending()).toBe(0);
  });

  it("flush は keepalive を付ける（pagehide）", async () => {
    const { impl, calls } = fakeFetch([200]);
    const logger = createUiLogger({ fetchImpl: impl });
    logger.log(draft("pass"));
    await logger.flush("pagehide");
    expect(calls[0]?.keepalive).toBe(true);
  });

  it("失敗しても操作を止めず、1回再送してから dropped に加算する", async () => {
    const { impl, calls } = fakeFetch([500, 500]);
    const logger = createUiLogger({ fetchImpl: impl });
    logger.log(draft("draw"));
    logger.log(draft("draw"));
    await logger.flush("manual");
    expect(calls).toHaveLength(2); // 初回 + 再送
    expect(logger.dropped()).toBe(2);
  });

  it("400 は再送せずに捨てる（内容の問題）", async () => {
    const { impl, calls } = fakeFetch([400]);
    const logger = createUiLogger({ fetchImpl: impl });
    logger.log(draft("bogus"));
    await logger.flush("manual");
    expect(calls).toHaveLength(1);
    expect(logger.dropped()).toBe(1);
  });

  it("無効理由は payload.disabledReason に入る", async () => {
    const { impl, calls } = fakeFetch([200]);
    const logger = createUiLogger({ fetchImpl: impl });
    logger.log({ ...draft("play-card"), actionId: "a1", disabledReason: "手札にない" });
    await logger.flush("manual");
    const body = calls[0].body as { events: Array<{ payload: Record<string, unknown>; actionId: string }> };
    expect(body.events[0]?.payload.disabledReason).toBe("手札にない");
    expect(body.events[0]?.actionId).toBe("a1");
  });
});
