import { describe, expect, it } from "vitest";
import { MAX_UI_EVENTS_PER_REQUEST, parseUiEventBatch } from "./uiEvents";

const event = (over: Record<string, unknown> = {}) => ({
  screen: "game",
  controlId: "draw",
  actionId: "act-1",
  payload: { handCountBefore: 7 },
  ...over,
});

describe("parseUiEventBatch", () => {
  it("正常なバッチを受け付ける", () => {
    const result = parseUiEventBatch(JSON.stringify({ events: [event()] }));
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.events[0]?.controlId).toBe("draw");
      expect(result.events[0]?.roomId).toBeNull();
    }
  });

  it("20件超は 400", () => {
    const events = Array.from({ length: MAX_UI_EVENTS_PER_REQUEST + 1 }, () => event());
    const result = parseUiEventBatch(JSON.stringify({ events }));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.status).toBe(400);
      expect(result.message).toContain("20件");
    }
  });

  it("16KB 超は 400（JSON を読む前に落とす）", () => {
    const big = JSON.stringify({ events: [event({ payload: { note: "x".repeat(17000) } })] });
    const result = parseUiEventBatch(big);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toContain("大きすぎ");
  });

  it("screen / controlId の欠損・空文字は 400", () => {
    for (const broken of [event({ screen: "" }), event({ controlId: "   " })]) {
      const result = parseUiEventBatch(JSON.stringify({ events: [broken] }));
      expect(result.ok).toBe(false);
    }
    const missing = parseUiEventBatch(JSON.stringify({ events: [{ screen: "game" }] }));
    expect(missing.ok).toBe(false);
  });

  it("禁止キーを含む payload は 400", () => {
    const result = parseUiEventBatch(
      JSON.stringify({ events: [event({ payload: { token: "secret" } })] }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toContain("token");
  });

  it("payload が配列・文字列なら 400", () => {
    for (const payload of [[1, 2], "text"]) {
      const result = parseUiEventBatch(JSON.stringify({ events: [event({ payload })] }));
      expect(result.ok).toBe(false);
    }
  });

  it("events が配列でない・空なら 400", () => {
    expect(parseUiEventBatch(JSON.stringify({ events: {} })).ok).toBe(false);
    expect(parseUiEventBatch(JSON.stringify({ events: [] })).ok).toBe(false);
    expect(parseUiEventBatch("{oops").ok).toBe(false);
  });

  it("playerId は入力にあっても採用しない（型に存在しない）", () => {
    const result = parseUiEventBatch(
      JSON.stringify({ events: [event({ playerId: "someone-else" })] }),
    );
    expect(result.ok).toBe(true);
    if (result.ok) expect("playerId" in result.events[0]!).toBe(false);
  });
});
