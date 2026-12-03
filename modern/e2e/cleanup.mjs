#!/usr/bin/env node
/**
 * E2E の検証データを削除する。
 *
 *   DATABASE_URL=postgresql://... node modern/e2e/cleanup.mjs
 *
 * **ログ（game_events / ui_events）は絶対に削除しない**（2026-12-03 の方針）。
 * 消すのは部屋・プレイヤー・ゲームだけ。FK は ON DELETE SET NULL なので、
 * 親を消してもログは残る（0008 で変更）。
 * ログは payload.e2e = true / session_id = 'e2e' のマーカーで後から除外して読む。
 */
import postgres from "postgres";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL を環境変数で渡してください");
  process.exit(2);
}
const sql = postgres(url, { ssl: "require", prepare: false, max: 1, connect_timeout: 10 });

try {
  // ログは消さない。部屋・プレイヤー・ゲームのみ削除する。
  const rooms = await sql`
    delete from rooms r using players p
     where p.id = r.owner_player_id and p.display_name like 'e2e-%'
    returning r.id`;
  const players = await sql`
    delete from players where display_name like 'e2e-%' returning p.id`;

  const counts = await sql`
    select (select count(*) from rooms) rooms,
           (select count(*) from players) players,
           (select count(*) from games) games,
           (select count(*) from game_events) game_events,
           (select count(*) from ui_events) ui_events`;
  console.log(`deleted rooms=${rooms.length} players=${players.length}（ログは残す）`);
  console.log(counts[0]);
} finally {
  await sql.end();
}
