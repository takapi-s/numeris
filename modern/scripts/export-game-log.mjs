#!/usr/bin/env node
/**
 * game_events を JSONL で書き出す（1 試合ずつ）。
 *
 * 使い方:
 *   DATABASE_URL=postgresql://... node modern/scripts/export-game-log.mjs --game 123 > game-123.jsonl
 *   DATABASE_URL=postgresql://... node modern/scripts/export-game-log.mjs --room R6NHRC --out /tmp/r.jsonl
 *   DATABASE_URL=postgresql://... node modern/scripts/export-game-log.mjs --limit 5
 *
 * 秘密は出さない（接続文字列は引数に取らず env のみ。ログにも書かない）。
 */

import fs from "node:fs";
import postgres from "postgres";

function parseArgs(argv) {
  const args = { game: null, room: null, limit: 20, out: null };
  for (let i = 2; i < argv.length; i += 1) {
    const key = argv[i];
    const value = argv[i + 1];
    if (key === "--game") { args.game = Number(value); i += 1; }
    else if (key === "--room") { args.room = String(value); i += 1; }
    else if (key === "--limit") { args.limit = Number(value); i += 1; }
    else if (key === "--out") { args.out = String(value); i += 1; }
  }
  return args;
}

const args = parseArgs(process.argv);
const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL を環境変数で渡してください（引数では受け取りません）");
  process.exit(2);
}

const sql = postgres(url, { ssl: "require", prepare: false, max: 1, connect_timeout: 10 });
const lines = [];

try {
  const rows = args.game
    ? await sql`
        select e.id, e.room_id, e.game_id, e.type, e.payload, e.created_at
        from game_events e where e.game_id = ${args.game} order by e.id asc`
    : args.room
      ? await sql`
          select e.id, e.room_id, e.game_id, e.type, e.payload, e.created_at
          from game_events e join rooms r on r.id = e.room_id
          where r.code = ${args.room} order by e.id asc`
      : await sql`
          select e.id, e.room_id, e.game_id, e.type, e.payload, e.created_at
          from game_events e order by e.id desc limit ${args.limit}`;

  for (const row of rows) {
    lines.push({
      source: "game",
      at: new Date(row.created_at).toISOString(),
      id: row.id,
      roomId: row.room_id,
      gameId: row.game_id,
      type: row.type,
      actionId: row.payload?.actionId ?? null,
      payload: row.payload,
    });
  }

  // ボタン操作ログ（ui_events）があれば時刻順にマージする。
  // 未作成の環境（0007 未適用）ではスキップして game_events だけを出す。
  try {
    const uiRows = await sql`
      select id, room_id, game_id, screen, control_id, action_id, payload, created_at
      from ui_events where game_id = ${args.game} order by created_at asc`;
    for (const row of uiRows) {
      lines.push({
        source: "ui",
        at: new Date(row.created_at).toISOString(),
        id: row.id,
        roomId: row.room_id,
        gameId: row.game_id,
        screen: row.screen,
        controlId: row.control_id,
        actionId: row.action_id,
        payload: row.payload,
      });
    }
  } catch (error) {
    console.error(`ui_events を読めませんでした（未作成なら無視してよい）: ${String(error.message).slice(0, 80)}`);
  }

  lines.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  const jsonl = lines.map((line) => JSON.stringify(line));
} finally {
  await sql.end();
}

const body = jsonl.join("\n") + (jsonl.length ? "\n" : "");
if (args.out) {
  fs.writeFileSync(args.out, body);
  console.error(`${jsonl.length} 行を ${args.out} に書き出しました`);
} else {
  process.stdout.write(body);
}
