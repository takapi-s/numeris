/**
 * 自動プレイ検証 CLI（第1段）。
 *
 * 使い方:
 *   node_modules/.bin/tsx tools/autoplay.ts
 *   node_modules/.bin/tsx tools/autoplay.ts --games 100 --players 2 --seed 1
 *   node_modules/.bin/tsx tools/autoplay.ts --players mixed   # 2/3/4/5 人を巡回
 *
 * 本番 DB / HTTP / wrangler には一切触れない。`Game` をプロセス内で生成して回すだけ。
 * 失敗時は seed・操作番号・直前 10 手・状態 JSON を出し、
 * `modern/cache/autoplay/seed-<seed>.json` へ完全なダンプを残す（cache/ は gitignore）。
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildAbilityDefinitions,
  formatFailureDump,
  runAutoplayGame,
} from "../apps/client/app/game/domain/autoplay";
import type {
  AutoplayGameResult,
  AutoplayPlayerCount,
} from "../apps/client/app/game/domain/autoplay";

const HERE = dirname(fileURLToPath(import.meta.url));
const CSV_PATH = resolve(HERE, "../packages/db/seeds/data/NormalDeck.csv");
const DUMP_DIR = resolve(HERE, "../cache/autoplay");

type CliOptions = {
  games: number;
  players: "2" | "3" | "4" | "5" | "mixed";
  seed: number;
  maxActions: number;
  drawPolicy: "playFirst" | "drawFirst";
  quiet: boolean;
};

function parseArgs(argv: string[]): CliOptions {
  const options: CliOptions = {
    games: 100,
    players: "2",
    seed: 1,
    maxActions: 1000,
    drawPolicy: "playFirst",
    quiet: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = argv[i + 1];
    switch (arg) {
      case "--games":
        options.games = Number(next);
        i += 1;
        break;
      case "--players":
        if (next !== "2" && next !== "3" && next !== "4" && next !== "5" && next !== "mixed") {
          throw new Error(`--players は 2 / 3 / 4 / 5 / mixed のいずれかです: ${String(next)}`);
        }
        options.players = next;
        i += 1;
        break;
      case "--seed":
        options.seed = Number(next);
        i += 1;
        break;
      case "--max-actions":
        options.maxActions = Number(next);
        i += 1;
        break;
      case "--draw-policy":
        if (next !== "play-first" && next !== "draw-first") {
          throw new Error(
            `--draw-policy は play-first / draw-first のいずれかです: ${String(next)}`,
          );
        }
        options.drawPolicy = next === "draw-first" ? "drawFirst" : "playFirst";
        i += 1;
        break;
      case "--quiet":
        options.quiet = true;
        break;
      case "--help":
      case "-h":
        console.log(
          [
            "usage: tsx tools/autoplay.ts [--games 100] [--players 2|3|4|5|mixed] [--seed 1] [--max-actions 1000] [--draw-policy play-first|draw-first] [--quiet]",
            "",
            "  --games       試合数（既定 100）",
            "  --players     人数（既定 2。mixed で 2/3/4/5 を巡回）",
            "  --seed        先頭試合のシード。試合 g は seed+g で再現できる",
            "  --max-actions 1 試合の操作上限（既定 1000。超えたら FAIL）",
            "  --draw-policy play-first（既定）は出せないときだけ引く。draw-first は毎ターン引き、",
            "                決着しないケースの再現用",
          ].join("\n"),
        );
        process.exit(0);
        break;
      default:
        throw new Error(`不明な引数です: ${arg}`);
    }
  }
  if (!Number.isFinite(options.games) || options.games <= 0)
    throw new Error("--games は正の整数です");
  if (!Number.isFinite(options.seed)) throw new Error("--seed は整数です");
  if (!Number.isFinite(options.maxActions) || options.maxActions <= 0) {
    throw new Error("--max-actions は正の整数です");
  }
  return options;
}

/** `NormalDeck.csv` から「アビリティ名 -> 枚数」を読む（本番シードと同じ表）。 */
function readAbilityCounts(): Map<string, number> {
  const rows = readFileSync(CSV_PATH, "utf8")
    .split(/\r?\n/)
    .slice(1)
    .filter((line) => line.trim().length > 0);
  const counts = new Map<string, number>();
  for (const line of rows) {
    const cells = line.split(",");
    const name = cells[0]?.trim() ?? "";
    const count = Number(cells[4]);
    if (!name || !Number.isFinite(count)) throw new Error(`CSV を読めません: ${line}`);
    counts.set(name, count);
  }
  return counts;
}

const PLAYER_COUNTS = [2, 3, 4, 5] as const;

function playerCountFor(index: number, mode: CliOptions["players"]): AutoplayPlayerCount {
  if (mode === "mixed") return PLAYER_COUNTS[index % PLAYER_COUNTS.length] ?? 2;
  return Number(mode) as AutoplayPlayerCount;
}

function average(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function main(): void {
  const options = parseArgs(process.argv.slice(2));
  const abilityCounts = readAbilityCounts();
  const abilities = buildAbilityDefinitions(abilityCounts);

  const results: AutoplayGameResult[] = [];
  const anomalyResults: AutoplayGameResult[] = [];

  for (let i = 0; i < options.games; i++) {
    const seed = options.seed + i;
    const playerCount = playerCountFor(i, options.players);
    const result = runAutoplayGame({
      seed,
      playerCount,
      abilities,
      abilityCounts,
      maxActions: options.maxActions,
      drawPolicy: options.drawPolicy,
    });
    results.push(result);
    if (result.anomalies.length > 0) anomalyResults.push(result);

    if (!options.quiet && result.anomalies.length > 0) {
      const anomaly = result.anomalies[0];
      if (anomaly) console.error(formatFailureDump(result, anomaly));
      mkdirSync(DUMP_DIR, { recursive: true });
      writeFileSync(
        resolve(DUMP_DIR, `seed-${seed}.json`),
        JSON.stringify(result, null, 2),
        "utf8",
      );
      console.error(`dump: ${resolve(DUMP_DIR, `seed-${seed}.json`)}`);
    }
  }

  const turns = results.map((r) => r.actions);
  const winners = results.filter((r) => r.status === "finished").length;
  const draws = results.filter((r) => r.status === "draw").length;
  const anomalyCount = anomalyResults.reduce((sum, r) => sum + r.anomalies.length, 0);
  const min = Math.min(...turns);
  const max = Math.max(...turns);
  const avg = average(turns);

  console.log(
    `seed=${options.seed} players=${options.players} games=${results.length} ` +
      `turns(avg=${avg.toFixed(1)},min=${min},max=${max}) ` +
      `winners=${winners} draws=${draws} anomalies=${anomalyCount}`,
  );

  if (options.players === "mixed") {
    for (const count of [2, 3, 4, 5] as const) {
      const subset = results.filter((r) => r.playerCount === count);
      if (subset.length === 0) continue;
      const subsetTurns = subset.map((r) => r.actions);
      console.log(
        `  players=${count} games=${subset.length} turns(avg=${average(subsetTurns).toFixed(1)},min=${Math.min(...subsetTurns)},max=${Math.max(...subsetTurns)}) ` +
          `winners=${subset.filter((r) => r.status === "finished").length} ` +
          `draws=${subset.filter((r) => r.status === "draw").length}`,
      );
    }
  }

  if (anomalyCount > 0) {
    console.error(`FAIL: ${anomalyResults.length} 試合で異常が出ました。`);
    for (const result of anomalyResults) {
      for (const anomaly of result.anomalies) {
        console.error(
          `  seed=${result.seed} action=${anomaly.actionIndex} turn=${anomaly.turnNumber} kind=${anomaly.kind}: ${anomaly.message}`,
        );
      }
    }
    process.exitCode = 1;
  }
}

main();
