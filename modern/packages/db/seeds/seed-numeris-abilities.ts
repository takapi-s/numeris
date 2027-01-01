import "dotenv/config";
import { readFile } from "node:fs/promises";
import path from "node:path";
import postgres from "postgres";
import {
  ABILITY_RULES,
  abilityRuleFor,
} from "../../../apps/client/app/game/abilities/abilityDefinitions";

type CsvRow = {
  name: string;
  title: string;
  playAbility: string;
  traitAbility: string;
  number: string;
};

function toInt(v: string): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.trunc(n);
}

/**
 * `--abilities-only` を付けると、アビリティ定義と配布枚数（abilities / deck_template_abilities）だけを更新する。
 * deck_templates / card_templates / deck_template_cards には触らない（本番の再シード用）。
 */
const ABILITIES_ONLY = process.argv.includes("--abilities-only");

async function main() {
  const csvPath = path.resolve(__dirname, "./data/NormalDeck.csv");
  const raw = await readFile(csvPath, "utf8");
  const lines = raw.split(/\r?\n/).filter((l) => l.trim().length > 0);
  const header = lines.shift();
  if (!header) throw new Error("CSV header missing");
  const cols = header.split(",");
  const idx = (key: string) => cols.indexOf(key);
  const rows: CsvRow[] = lines.map((line) => {
    const parts = line.split(",");
    return {
      name: parts[idx("name")] ?? "",
      title: parts[idx("title")] ?? "",
      playAbility: parts[idx("playAbility")] ?? "",
      traitAbility: parts[idx("traitAbility")] ?? "",
      number: parts[idx("number")] ?? "0",
    };
  });

  // 効果は推測しない。CSV の全行が明示テーブル（abilityDefinitions.ts）に定義されていることを先に確かめる。
  const csvNames = rows.map((r) => r.name.trim()).filter(Boolean);
  const missing = csvNames.filter((name) => !abilityRuleFor(name));
  if (missing.length) {
    throw new Error(
      `効果定義が無いアビリティがあります: ${missing.join(", ")} — apps/client/app/game/abilities/abilityDefinitions.ts に追記してください`,
    );
  }
  const extra = ABILITY_RULES.map((a) => a.name).filter((name) => !csvNames.includes(name));
  if (extra.length) {
    throw new Error(`CSV に無いアビリティ定義があります: ${extra.join(", ")}`);
  }

  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error(
      "DATABASE_URL is required (set it to your local Supabase postgres connection string)",
    );
  }

  // ローカル（127.0.0.1 / localhost）は SSL 無し、リモート（Supabase など）は必須。
  const isLocal = /@(?:localhost|127\.0\.0\.1|\[::1\])(?::|\/)/.test(databaseUrl);
  const sql = postgres(databaseUrl, { ssl: isLocal ? false : "require" });

  try {
    await sql.begin(async (tx) => {
      // Ensure deck template exists
      const deckSlug = "normal";
      const deckName = "Normal";
      const deckTemplateRows =
        await (tx as any)`select id from deck_templates where slug = ${deckSlug} limit 1`;
      if (ABILITIES_ONLY && !deckTemplateRows?.[0]?.id) {
        throw new Error(
          `deck_templates(slug='${deckSlug}') が見つかりません。先に通常のシード（--abilities-only 無し）を流してください。`,
        );
      }
      const deckTemplateId =
        deckTemplateRows?.[0]?.id ??
        (
          await (tx as any)`
            insert into deck_templates (slug, name, version)
            values (${deckSlug}, ${deckName}, 1)
            on conflict (slug) do update set name = excluded.name
            returning id
          `
        )[0]!.id;

      if (!ABILITIES_ONLY) {
        // Ensure card templates and base deck composition (0:1枚, 1-9:2枚 per color)
        const colors = ["red", "green", "blue", "yellow"] as const;
        for (const color of colors) {
          for (let n = 0; n <= 9; n++) {
            const slug = `${color}_${n}`;
            const cardRows =
              await (tx as any)`select id from card_templates where slug = ${slug} limit 1`;
            const cardTemplateId =
              cardRows?.[0]?.id ??
              (
                await (tx as any)`
                  insert into card_templates (slug, color, number)
                  values (${slug}, ${color}, ${n})
                  on conflict (slug) do update set color = excluded.color, number = excluded.number
                  returning id
                `
              )[0]!.id;

            // ノーマルデッキは 3 色 × 0-9 × 各2枚 = 60 枚（アビリティのプール合計 60 と一致させる）。
            const count = 2;
            await (tx as any)`
              insert into deck_template_cards (deck_template_id, card_template_id, count)
              values (${deckTemplateId}, ${cardTemplateId}, ${count})
              on conflict (deck_template_id, card_template_id) do update set count = excluded.count
            `;
          }
        }
      }

      for (const r of rows) {
        const name = r.name.trim();
        if (!name) continue;
        const title = r.title.trim() || name;

        const deckCount = toInt(r.number);
        // 効果は推測せず、明示テーブルの値をそのまま書く（効果なしでも null ではなく [] を入れる）。
        const rule = abilityRuleFor(name);
        if (!rule) throw new Error(`効果定義が無いアビリティです: ${name}`);

        await (tx as any)`
          insert into abilities (name, title, can_play_rule, on_play_effects, trait_effects)
          values (
            ${name},
            ${title},
            ${(rule.canPlayRule as any) ?? null},
            ${rule.onPlayEffects as any},
            ${(rule.traitEffects as any) ?? null}
          )
          on conflict (name) do update set
            title = excluded.title,
            can_play_rule = excluded.can_play_rule,
            on_play_effects = excluded.on_play_effects,
            trait_effects = excluded.trait_effects,
            updated_at = now()
        `;

        // Deck template ability counts belong to the deck, not ability definition.
        // normal も含めて CSV の枚数を書く（プール合計を 60 枚に揃える。seed-normal-deck.mjs と同じ値）。
        if (deckCount > 0) {
          await (tx as any)`
            insert into deck_template_abilities (deck_template_id, ability_name, count)
            values (${deckTemplateId}, ${name}, ${deckCount})
            on conflict (deck_template_id, ability_name) do update set count = excluded.count
          `;
        }
      }
    });
  } finally {
    await sql.end({ timeout: 5 });
  }

  // eslint-disable-next-line no-console
  console.log(`Seeded abilities: ${rows.length}${ABILITIES_ONLY ? " (abilities only)" : ""}`);
}

main().catch((e) => {
  // eslint-disable-next-line no-console
  console.error(e);
  process.exit(1);
});
