#!/usr/bin/env node
/**
 * `action_id` が ui_events と game_events の両方にあることを確認する。
 *
 *   DATABASE_URL=postgresql://... node modern/e2e/verify-actionid.mjs --game 123
 *
 * 行数ではなく action_id で突合する（E2E 自身の操作で件数は変わるため）。
 */
import postgres from "postgres";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL を環境変数で渡してください");
  process.exit(2);
}
const gameArgIndex = process.argv.indexOf("--game");
const gameId = gameArgIndex > 0 ? Number(process.argv[gameArgIndex + 1]) : null;
if (!gameId) {
  console.error("--game <id> を指定してください");
  process.exit(2);
}

const sql = postgres(url, { ssl: "require", prepare: false, max: 1, connect_timeout: 10 });
try {
  const rows = await sql`
    select u.action_id,
           u.control_id,
           count(distinct g.id) as game_rows,
           string_agg(distinct g.type, ',') as game_types
      from ui_events u
      left join game_events g
        on g.game_id = u.game_id and g.payload->>'actionId' = u.action_id
     where u.game_id = ${gameId}
     group by u.action_id, u.control_id
     order by u.action_id nulls last`;

  const matched = rows.filter((row) => Number(row.game_rows) > 0);
  const unmatched = rows.filter((row) => Number(row.game_rows) === 0);
  console.table(rows.map((r) => ({
    action_id: r.action_id,
    control: r.control_id,
    game_rows: Number(r.game_rows),
    game_types: r.game_types,
  })));
  console.log(`matched=${matched.length} unmatched=${unmatched.length}`);
  if (matched.length === 0) {
    console.error("ui_events と game_events を action_id で突合できませんでした");
    process.exitCode = 1;
  }
} finally {
  await sql.end();
}
