import { describe, expect, it } from "vitest";
import {
  type LogLine,
  buildGameLogLines,
  renderJsonl,
  sortLines,
} from "../../../../../scripts/lib/game-log-format.mjs";

const gameRow = (over: Record<string, unknown> = {}) => ({
  id: 1,
  room_id: 10,
  game_id: 20,
  type: "card_played",
  payload: { seq: 1, actionId: "act-1" },
  created_at: "2026-12-03T03:00:00.000Z",
  ...over,
});

const uiRow = (over: Record<string, unknown> = {}) => ({
  id: 1,
  room_id: 10,
  game_id: 20,
  screen: "game",
  control_id: "play-card",
  action_id: "act-1",
  payload: { cardId: "c1" },
  created_at: "2026-12-03T03:00:00.100Z",
  ...over,
});

describe("game-log-format", () => {
  it("game_events の行を JSONL 用に変換する（actionId 付き）", () => {
    const { lines } = buildGameLogLines({ gameRows: [gameRow()] });
    expect(lines).toHaveLength(1);
    expect(lines[0].source).toBe("game");
    expect(lines[0].actionId).toBe("act-1");
    expect(lines[0].type).toBe("card_played");
  });

  it("ui_events とマージして時刻順に並べる", () => {
    const { lines } = buildGameLogLines({ gameRows: [gameRow()], uiRows: [uiRow()] });
    expect(lines.map((line: LogLine) => line.source)).toEqual(["game", "ui"]);
    expect(lines[0].actionId).toBe(lines[1].actionId);
  });

  it("同時刻は game → ui、id 昇順で安定する", () => {
    const same = "2026-12-03T03:00:00.000Z";
    const sorted = sortLines([
      { source: "ui", at: same, id: 2 },
      { source: "game", at: same, id: 1 },
      { source: "ui", at: same, id: 1 },
    ] as unknown as LogLine[]);
    expect(sorted.map((line: LogLine) => `${line.source}${line.id}`)).toEqual([
      "game1",
      "ui1",
      "ui2",
    ]);
  });

  it("renderJsonl は末尾に改行を付け、空配列なら空文字を返す", () => {
    const { lines } = buildGameLogLines({ gameRows: [gameRow()] });
    const text = renderJsonl(lines);
    expect(text.endsWith("\n")).toBe(true);
    expect(text.trim().split("\n")).toHaveLength(1);
    expect(renderJsonl([])).toBe("");
  });

  it("renderJsonl は未定義参照を作らない（try ブロック外から呼べる）", () => {
    // 修正前は jsonl が try の中で宣言されていて ReferenceError になっていた
    const { lines } = buildGameLogLines({ gameRows: [], uiRows: [] });
    expect(() => renderJsonl(lines)).not.toThrow();
    expect(renderJsonl(lines)).toBe("");
  });

  it("複数行を NDJSON として出す（各行が JSON として読める）", () => {
    const { lines } = buildGameLogLines({
      gameRows: [gameRow(), gameRow({ id: 2, payload: { seq: 2, actionId: "act-2" } })],
      uiRows: [uiRow()],
    });
    const rows = renderJsonl(lines).trim().split("\n").map((line: string) => JSON.parse(line));
    expect(rows).toHaveLength(3);
    expect(rows.map((row: LogLine) => row.actionId)).toContain("act-2");
  });

  it("ui_events が読めない場合は uiError を返し、game 側は出す", () => {
    const { lines, uiError } = buildGameLogLines({
      gameRows: [gameRow()],
      uiError: "relation \"ui_events\" does not exist",
    });
    expect(uiError).toContain("ui_events");
    expect(lines).toHaveLength(1);
  });

  it("配列以外を渡すと renderJsonl は例外にする", () => {
    expect(() => renderJsonl(undefined as unknown as LogLine[])).toThrow(TypeError);
  });
});
