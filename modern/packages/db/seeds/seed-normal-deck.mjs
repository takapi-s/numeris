// ノーマルデッキのテンプレートを投入する冪等シード
// 使い方: DATABASE_URL=... node seed-normal-deck.mjs
import fs from "node:fs";
import postgres from "postgres";

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is required");
const sql = postgres(url, { ssl: "require", max: 1 });

const colors = ["red", "green", "blue"];
const numbers = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
const COPIES = 2; // legacy の createDeck() は2セット

// NormalDeck.csv: name,title,playAbility,traitAbility,number
const csvPath = new URL("./data/NormalDeck.csv", import.meta.url);
const rows = fs
  .readFileSync(csvPath, "utf8")
  .split(/\r?\n/)
  .slice(1)
  .filter((l) => l.trim());
const abilities = rows.map((line) => {
  const cells = line.split(",");
  return { name: cells[0].trim(), count: Number(cells[4]) };
});

try {
  await sql.begin(async (tx) => {
    // 1) card_templates
    for (const color of colors) {
      for (const number of numbers) {
        await tx`
          insert into card_templates (slug, color, number)
          values (${`${color}-${number}`}, ${color}::card_color, ${number})
          on conflict (slug) do update set color = excluded.color, number = excluded.number
        `;
      }
    }

    // 2) deck_templates
    const [tpl] = await tx`
      insert into deck_templates (slug, name, version)
      values ('normal', 'ノーマル', 1)
      on conflict (slug) do update set name = excluded.name
      returning id
    `;

    // 3) deck_template_cards
    for (const color of colors) {
      for (const number of numbers) {
        const slug = `${color}-${number}`;
        const [{ id }] = await tx`select id from card_templates where slug = ${slug}`;
        await tx`
          insert into deck_template_cards (deck_template_id, card_template_id, count)
          values (${tpl.id}, ${id}, ${COPIES})
          on conflict (deck_template_id, card_template_id) do update set count = excluded.count
        `;
      }
    }

    // 4) deck_template_abilities（abilities に存在する名前のみ）
    for (const a of abilities) {
      const exists = await tx`select 1 from abilities where name = ${a.name}`;
      if (exists.length === 0) {
        console.log(`skip ability (not found): ${a.name}`);
        continue;
      }
      await tx`
        insert into deck_template_abilities (deck_template_id, ability_name, count)
        values (${tpl.id}, ${a.name}, ${a.count})
        on conflict (deck_template_id, ability_name) do update set count = excluded.count
      `;
    }
  });

  const [c] = await sql`select count(*)::int as n from card_templates`;
  const [t] = await sql`select count(*)::int as n from deck_templates`;
  const [tc] = await sql`select count(*)::int as n from deck_template_cards`;
  const [ta] = await sql`select count(*)::int as n from deck_template_abilities`;
  console.log(
    `OK card_templates=${c.n} deck_templates=${t.n} deck_template_cards=${tc.n} deck_template_abilities=${ta.n}`,
  );
} finally {
  await sql.end({ timeout: 5 });
}
