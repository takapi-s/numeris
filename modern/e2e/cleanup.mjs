#!/usr/bin/env node
/**
 * E2E の検証データを削除する（本番 DB）。
 *
 *   DATABASE_URL=postgresql://... node modern/e2e/cleanup.mjs
 *
 * 条件で消す（作った id を覚える方式にしない。前回それで残した）:
 *   display_name like 'log-%' or 'chk-%' or 'test-%' or 'e2e-%'
 * 削除後に rooms / players / games / game_events / ui_events の実数を出す。
 */
import postgres from "postgres";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL を環境変数で渡してください");
  process.exit(2);
}
const sql = postgres(url, { ssl: "require", prepare: false, max: 1, connect_timeout: 10 });
const pattern = ["log-%", "chk-%", "test-%", "e2e-%"];

try {
  const rooms = await sql`
    delete from rooms r using players p
     where p.id = r.owner_player_id
       and (p.display_name like ${pattern[0]} or p.display_name like ${pattern[1]}
            or p.display_name like ${pattern[2]} or p.display_name like ${pattern[3]})
    returning r.id`;
  const players = await sql`
    delete from players p
     where p.display_name like ${pattern[0]} or p.display_name like ${pattern[1]}
        or p.display_name like ${pattern[2]} or p.display_name like ${pattern[3]}
    returning p.id`;
  const counts = await sql`
    select (select count(*) from rooms) rooms,
           (select count(*) from players) players,
           (select count(*) from games) games,
           (select count(*) from game_events) game_events,
           (select count(*) from ui_events) ui_events`;
  console.log(`deleted rooms=${rooms.length} players=${players.length}`);
  console.log(counts[0]);
} finally {
  await sql.end();
}
