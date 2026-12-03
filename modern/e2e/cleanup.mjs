#!/usr/bin/env node
/**
 * E2E の検証データを削除する。
 *
 *   DATABASE_URL=postgresql://... node modern/e2e/cleanup.mjs
 *
 * 消す対象は「作った id」ではなく**条件**で特定する（id を覚える方式は漏れる）。
 *   1. ui_events / game_events の e2e マーカー（E2E は x-e2e ヘッダを送る）
 *   2. e2e-% のプレイヤーが owner の部屋
 *   3. e2e-% のプレイヤー
 * プレイヤーは ON DELETE SET NULL なので、プレイヤーを消しても ui_events は残る。
 * だから 1 を先に、マーカーで消す。
 */
import postgres from "postgres";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL を環境変数で渡してください");
  process.exit(2);
}
const sql = postgres(url, { ssl: "require", prepare: false, max: 1, connect_timeout: 10 });

try {
  const uiEvents = await sql`
    delete from ui_events
     where session_id = 'e2e' or payload->>'e2e' = 'true'
    returning id`;
  const gameEvents = await sql`
    delete from game_events where payload->>'e2e' = 'true' returning id`;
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
  console.log(
    `deleted ui_events=${uiEvents.length} game_events=${gameEvents.length} rooms=${rooms.length} players=${players.length}`,
  );
  console.log(counts[0]);
} finally {
  await sql.end();
}
