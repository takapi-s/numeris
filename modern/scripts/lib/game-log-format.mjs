/**
 * game_events と ui_events を 1 本の JSONL にまとめる純粋関数。
 * DB に触らないので、単体テストで「実行できること」を固定できる。
 *
 * 2026-12-03: 以前は export スクリプトの try ブロック内で jsonl を宣言し、
 * 外から参照して ReferenceError になっていた（テストが終端処理を通っていなかった）。
 * そのため描画をこの関数に切り出し、必ずテストから呼ぶ。
 */

/** game_events の行 → JSONL 用オブジェクト。 */
export function gameEventLine(row) {
  return {
    source: "game",
    at: new Date(row.created_at).toISOString(),
    id: row.id,
    roomId: row.room_id,
    gameId: row.game_id,
    type: row.type,
    actionId: row.payload?.actionId ?? null,
    payload: row.payload,
  };
}

/** ui_events の行 → JSONL 用オブジェクト。 */
export function uiEventLine(row) {
  return {
    source: "ui",
    at: new Date(row.created_at).toISOString(),
    id: row.id,
    roomId: row.room_id,
    gameId: row.game_id,
    screen: row.screen,
    controlId: row.control_id,
    actionId: row.action_id,
    payload: row.payload,
  };
}

/** 時刻順（同時刻は source→id で安定化）に並べる。 */
export function sortLines(lines) {
  return [...lines].sort((a, b) => {
    if (a.at !== b.at) return a.at < b.at ? -1 : 1;
    if (a.source !== b.source) return a.source === "game" ? -1 : 1;
    return (a.id ?? 0) - (b.id ?? 0);
  });
}

/**
 * 両テーブルの行を受け取り、時刻順にマージした行配列を返す。
 * `uiError` は ui_events が無い環境（0007 未適用）で、握りつぶさず呼び出し側に渡す。
 */
export function buildGameLogLines({ gameRows = [], uiRows = [], uiError = null }) {
  const lines = [...gameRows.map(gameEventLine), ...uiRows.map(uiEventLine)];
  return { lines: sortLines(lines), uiError };
}

/** 行配列 → JSONL 文字列（末尾に改行。空なら空文字）。 */
export function renderJsonl(lines) {
  if (!Array.isArray(lines)) {
    throw new TypeError("renderJsonl: 行配列を渡してください");
  }
  if (lines.length === 0) return "";
  return `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`;
}
