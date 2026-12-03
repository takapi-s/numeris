#!/usr/bin/env node
/**
 * 自動プレイ検証（第2段・HTTP）。
 *
 * プレイヤーを HTTP で作り、部屋作成 → 参加 → 開始 → 決着までを
 * 実際のサーバー（Workers）に対して自動で進める。第1段（tools/autoplay.ts）が
 * エンジン直結なのに対し、こちらは画面と同じ経路（form POST / loader）を通す。
 *
 *   # ドライラン（既定。計画だけ出して終了）
 *   node_modules/.bin/tsx tools/autoplay-http.mjs
 *
 *   # ローカルに対して 1 回だけ実行（既定は 2 人）
 *   node_modules/.bin/tsx tools/autoplay-http.mjs --execute --base-url http://localhost:5173
 *
 *   # 5 人対戦
 *   node_modules/.bin/tsx tools/autoplay-http.mjs --execute --players 5 \
 *     --base-url http://localhost:5173
 *
 *   # 本番に対して 1 回だけ実行（2 つのゲートが必要）
 *   E2E_ALLOW_PROD=1 DATABASE_URL=postgresql://... \
 *     node_modules/.bin/tsx tools/autoplay-http.mjs --confirm-prod \
 *       --base-url https://numeris.<sub>.workers.dev
 *
 * 安全策:
 * - 既定はドライラン。`--execute`（または `--confirm-prod`）が無い限りリクエストを送らない
 * - `workers.dev` / `numeris.` を含む URL は `E2E_ALLOW_PROD=1` と `--confirm-prod` の両方が必要
 * - 1 プロセス 1 試合。テストループやリトライはしない（連続実行はロックで拒否）
 * - ログ（game_events / ui_events）は削除しない。消すのは部屋・プレイヤー・ゲームだけ
 *   （FK は ON DELETE SET NULL。0008_logs_survive_parent_delete.sql）
 *
 * 検証する不変条件:
 * 1. カード保存則: 60 枚と ID の多重集合が全操作で不変
 * 2. 決着: `maxActions` 以内に status が finished / draw
 * 3. 手番: pass で turnNumber が増える / draw の turnNumber の扱い / extraTurn の連鎖上限
 * 4. 5xx が 0 件（4xx は不正操作として記録のみ）
 * 5. action_id: ui_events.action_id と game_events.payload->>'actionId' の一致（DB 接続時）
 * 6. seq: game_events の payload.seq が 1..N で欠番なし（DB 接続時）
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { UNSAFE_decodeViaTurboStream } from "react-router";
import {
  DECK_CARD_COUNT,
  canDrawAny,
  cardSignature,
  checkCardConservation,
  checkZeroHands,
  createSeededRandom,
  handCounts,
  listLegalPlays,
  totalCardCount,
} from "../apps/client/app/game/domain/autoplay";

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT_DIR = resolve(HERE, "../cache/autoplay-http");
const LOCK_PATH = resolve(OUT_DIR, ".lock");
const LOCK_TTL_MS = 30 * 60 * 1000;

export const DEFAULT_MAX_ACTIONS = 300;
const DEFAULT_TIMEOUT_MS = 30_000;
const STALL_LIMIT = 100;
/** 部屋の定員（apps/client/app/domain/repositories/RoomRepository.ts の MAX_ROOM_PLAYERS と揃える）。 */
export const MAX_PLAYERS = 5;
/** プレイヤー a〜e。先頭の n 人を使う。 */
export const PLAYER_KEYS = ["a", "b", "c", "d", "e"];

/* ------------------------------------------------------------------ */
/* URL / 安全ゲート                                                    */
/* ------------------------------------------------------------------ */

/** 本番らしき URL か（workers.dev のサブドメイン、または numeris. を含むホスト）。 */
export function isProdLikeUrl(baseUrl) {
  let host;
  try {
    host = new URL(baseUrl).hostname;
  } catch {
    return false;
  }
  return /(^|\.)workers\.dev$/i.test(host) || /(^|\.)numeris\./i.test(host);
}

/**
 * 実行モードを決める。
 * - dry: 何も送らない（既定）
 * - refuse: 実行が指示されたがゲート不足（終了コード 2）
 * - run: 実行
 */
export function decideRunMode({ execute, confirmProd, allowProd, prodLike }) {
  if (!execute && !confirmProd) {
    return {
      mode: "dry",
      reason: "明示フラグ（--execute / --confirm-prod）が無いためドライラン",
    };
  }
  if (prodLike && allowProd !== true) {
    return {
      mode: "refuse",
      reason:
        "本番らしき URL です。意図して実行するなら E2E_ALLOW_PROD=1 を付けてください（--confirm-prod だけでは起動しません）",
    };
  }
  if (prodLike && !confirmProd) {
    return {
      mode: "refuse",
      reason:
        "本番らしき URL です。本番のログは消せないため --confirm-prod も必要です（E2E_ALLOW_PROD=1 だけでは起動しません）",
    };
  }
  return { mode: "run", reason: "" };
}

/* ------------------------------------------------------------------ */
/* CLI 引数                                                            */
/* ------------------------------------------------------------------ */

export function parseArgs(argv, env = process.env) {
  const options = {
    baseUrl: env.E2E_BASE_URL ?? "http://localhost:5173",
    execute: false,
    confirmProd: false,
    force: false,
    cleanup: true,
    players: 2,
    maxActions: DEFAULT_MAX_ACTIONS,
    drawPolicy: "play-first",
    seed: 4242,
    timeoutMs: DEFAULT_TIMEOUT_MS,
    databaseUrl: env.DATABASE_URL ?? null,
    jsonPath: null,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = argv[i + 1];
    switch (arg) {
      case "--base-url":
        options.baseUrl = String(next ?? "");
        i += 1;
        break;
      case "--execute":
        options.execute = true;
        break;
      case "--confirm-prod":
        options.confirmProd = true;
        break;
      case "--force":
        options.force = true;
        break;
      case "--keep-data":
      case "--no-cleanup":
        options.cleanup = false;
        break;
      case "--max-actions":
        options.maxActions = Number(next);
        i += 1;
        break;
      case "--players": {
        const value = Number(next);
        if (!Number.isInteger(value) || value < 2 || value > MAX_PLAYERS) {
          throw new Error(`--players は 2〜${MAX_PLAYERS} の整数です: ${String(next)}`);
        }
        options.players = value;
        i += 1;
        break;
      }
      case "--draw-policy":
        if (next !== "play-first" && next !== "draw-first") {
          throw new Error(
            `--draw-policy は play-first / draw-first のいずれかです: ${String(next)}`,
          );
        }
        options.drawPolicy = next;
        i += 1;
        break;
      case "--seed":
        options.seed = Number(next);
        i += 1;
        break;
      case "--timeout-ms":
        options.timeoutMs = Number(next);
        i += 1;
        break;
      case "--database-url":
        options.databaseUrl = String(next ?? "");
        i += 1;
        break;
      case "--json":
        options.jsonPath = String(next ?? "");
        i += 1;
        break;
      case "--help":
      case "-h":
        options.help = true;
        break;
      default:
        throw new Error(`不明な引数です: ${arg}`);
    }
  }

  if (!/^https?:\/\//.test(options.baseUrl)) {
    throw new Error(`--base-url は http(s) URL で指定してください: ${options.baseUrl}`);
  }
  if (!Number.isFinite(options.maxActions) || options.maxActions <= 0) {
    throw new Error("--max-actions は正の整数です");
  }
  if (!Number.isFinite(options.seed)) throw new Error("--seed は整数です");
  if (!Number.isFinite(options.timeoutMs) || options.timeoutMs <= 0) {
    throw new Error("--timeout-ms は正の整数です");
  }
  options.baseUrl = options.baseUrl.replace(/\/+$/, "");
  return options;
}

const HELP = `usage: tsx tools/autoplay-http.mjs [options]

  --base-url <url>       対象の基底 URL（既定: E2E_BASE_URL か http://localhost:5173）
  --execute              実際に HTTP を送る（既定はドライラン）
  --confirm-prod         本番向けの明示確認（--execute を含む。E2E_ALLOW_PROD=1 も必要）
  --max-actions <n>      1 試合の操作上限（既定 ${DEFAULT_MAX_ACTIONS}）
  --players <n>          参加人数 2〜${MAX_PLAYERS}（既定 2。a〜e の n 人で遊ぶ）
  --draw-policy <p>      play-first（既定）/ draw-first
  --seed <n>             行動選択のシード（既定 4242）
  --timeout-ms <n>       1 リクエストのタイムアウト（既定 ${DEFAULT_TIMEOUT_MS}）
  --database-url <url>   検証と後始末に使う DB（既定: DATABASE_URL）
  --keep-data            部屋・プレイヤーを消さない（ログは元から消さない）
  --json <path>          結果 JSON の出力先（既定 cache/autoplay-http/run-<ts>.json）
  --force                直近の実行ロックを無視する
`;

/* ------------------------------------------------------------------ */
/* Cookie（プレイヤーごとのセッション）                                */
/* ------------------------------------------------------------------ */

export function createCookieJar() {
  const cookies = new Map();
  return {
    header() {
      return [...cookies.entries()].map(([name, value]) => `${name}=${value}`).join("; ");
    },
    store(setCookieValues) {
      for (const raw of setCookieValues ?? []) {
        const segments = String(raw).split(";");
        const pair = segments[0] ?? "";
        const eq = pair.indexOf("=");
        if (eq <= 0) continue;
        const name = pair.slice(0, eq).trim();
        const value = pair.slice(eq + 1).trim();
        const attrs = segments.slice(1).map((s) => s.trim().toLowerCase());
        const expired =
          attrs.includes("max-age=0") ||
          attrs.some((attr) => {
            if (!attr.startsWith("expires=")) return false;
            const at = Date.parse(attr.slice("expires=".length));
            return Number.isFinite(at) && at <= Date.now();
          });
        if (expired) cookies.delete(name);
        else cookies.set(name, value);
      }
    },
    get(name) {
      return cookies.get(name) ?? null;
    },
    size() {
      return cookies.size;
    },
  };
}

/* ------------------------------------------------------------------ */
/* HTTP クライアント                                                    */
/* ------------------------------------------------------------------ */

export class PlayerHttp {
  constructor({ baseUrl, displayName, timeoutMs, recorder, tag }) {
    this.baseUrl = baseUrl;
    this.displayName = displayName;
    this.timeoutMs = timeoutMs;
    this.recorder = recorder;
    this.tag = tag;
    this.jar = createCookieJar();
    this.playerId = null;
  }

  async request(method, path, { form, kind = "http", tag } = {}) {
    const url = new URL(path, this.baseUrl);
    const headers = { "x-e2e": "1" };
    const cookie = this.jar.header();
    if (cookie) headers.cookie = cookie;
    let body;
    if (form) {
      body = new URLSearchParams(form).toString();
      headers["content-type"] = "application/x-www-form-urlencoded";
    }

    const started = performance.now();
    let response = null;
    let error = null;
    try {
      response = await fetch(url, {
        method,
        headers,
        body,
        redirect: "manual",
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (caught) {
      error = caught instanceof Error ? caught.message : String(caught);
    }
    const ms = performance.now() - started;

    if (response) this.jar.store(response.headers.getSetCookie());
    this.recorder.push({
      tag: tag ?? this.tag,
      kind,
      method,
      path: `${url.pathname}${url.search}`,
      status: response?.status ?? 0,
      ms,
      error,
    });
    return { response, ms, error, url };
  }

  /** 本文を読み切る（接続を解放し、エラー時の抜粋に使う）。 */
  async text(response, limit = 400) {
    if (!response) return "";
    try {
      const raw = await response.text();
      return raw.slice(0, limit);
    } catch {
      return "";
    }
  }

  async discard(response) {
    if (!response) return;
    try {
      await response.arrayBuffer();
    } catch {
      // 読めなくても致命的ではない
    }
  }
}

function locationPathOf(response, baseUrl) {
  const location = response?.headers.get("location");
  if (!location) return null;
  try {
    return new URL(location, baseUrl).pathname;
  } catch {
    return null;
  }
}

/** `/rooms/ABC123` → `ABC123`。 */
export function extractRoomCode(pathname) {
  if (typeof pathname !== "string") return null;
  const match = /\/rooms\/([A-Za-z0-9]{4,12})(?:\/)?$/.exec(pathname);
  return match ? match[1].toUpperCase() : null;
}

/* ------------------------------------------------------------------ */
/* 行動選択（第1段と同じ規則）                                         */
/* ------------------------------------------------------------------ */

function toPlayAction(choice) {
  return {
    type: "play",
    cardId: choice.card.id,
    targetCardId: choice.options?.targetCardId ?? null,
    targetPlayerId: choice.options?.targetPlayerId ?? null,
  };
}

/**
 * 第1段 `runAutoplayGame` と同じ方針で 1 手を選ぶ。
 * play-first: 出せる札があれば出す → 出せないときだけ引く → 引けなければパス。
 */
export function chooseAction(state, abilitiesByName, { drawPolicy = "play-first", random } = {}) {
  const rng = typeof random === "function" ? random : Math.random;
  const actor = state.currentTurnPlayerId;
  const drawFirst = drawPolicy === "draw-first";
  const legal = listLegalPlays(state, actor, abilitiesByName);
  const pickFrom = (items) =>
    items.length === 0 ? null : (items[Math.floor(rng() * items.length)] ?? null);

  const choice = drawFirst ? null : pickFrom(legal);
  if (!drawFirst && choice) return toPlayAction(choice);

  if (!state.hasDrawnThisTurn && canDrawAny(state)) {
    return { type: "draw", cardId: null, targetCardId: null, targetPlayerId: null };
  }

  const fallback = choice ?? pickFrom(legal);
  if (fallback) return toPlayAction(fallback);
  return { type: "pass", cardId: null, targetCardId: null, targetPlayerId: null };
}

/**
 * 4xx（不正操作）で別の手へ切り替える。引けるなら引き、引けなければパス。
 * 同じ手しか無ければ null（無限に同じ不正操作を繰り返さない）。
 */
export function fallbackActionFor(state, action) {
  if (action.type !== "draw" && !state.hasDrawnThisTurn && canDrawAny(state)) {
    return { type: "draw", cardId: null, targetCardId: null, targetPlayerId: null };
  }
  if (action.type !== "pass") {
    return { type: "pass", cardId: null, targetCardId: null, targetPlayerId: null };
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* loaderData の取り出し（single fetch）                               */
/* ------------------------------------------------------------------ */
/** turbo-stream を復号し、game を持つ route の loaderData を返す。 */
export function pickGameRouteData(routes) {
  if (!routes || typeof routes !== "object") return null;
  for (const [routeId, entry] of Object.entries(routes)) {
    const data = entry?.data;
    if (data && typeof data === "object" && "game" in data && "room" in data) {
      return { routeId, data };
    }
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* 突合・検証（純粋関数）                                              */
/* ------------------------------------------------------------------ */

/** seq が 1..N の連続かを判定する。 */
export function verifySeqContinuity(seqs) {
  const list = [...seqs].sort((a, b) => a - b);
  const problems = [];
  let last = 0;
  for (const value of list) {
    if (!Number.isFinite(value)) {
      problems.push(`数値でない seq があります: ${String(value)}`);
      continue;
    }
    if (value === last) {
      problems.push(`seq が重複しています: ${value}`);
      continue;
    }
    if (value !== last + 1) {
      problems.push(`seq が飛んでいます: ${last} の次が ${value}`);
      last = value;
      continue;
    }
    last = value;
  }
  return {
    ok: problems.length === 0,
    total: list.length,
    maxSeq: list.length > 0 ? (list[list.length - 1] ?? 0) : 0,
    problems: problems.slice(0, 5),
  };
}

/** 送った action_id と DB の action_id を突合する。 */
export function compareActionIds(sentActionIds, uiActionIds, gameActionIds) {
  const sent = new Set(sentActionIds);
  const ui = new Set(uiActionIds.filter(Boolean));
  const game = new Set(gameActionIds.filter(Boolean));
  const missingInUi = [...sent].filter((id) => !ui.has(id));
  const missingInGame = [...sent].filter((id) => !game.has(id));
  const extraInUi = [...ui].filter((id) => !sent.has(id));
  const extraInGame = [...game].filter((id) => !sent.has(id));
  return {
    ok: missingInUi.length === 0 && missingInGame.length === 0,
    sent: sent.size,
    ui: ui.size,
    game: game.size,
    missingInUi: missingInUi.slice(0, 10),
    missingInGame: missingInGame.slice(0, 10),
    extraInUi: extraInUi.slice(0, 10),
    extraInGame: extraInGame.slice(0, 10),
  };
}

/* ------------------------------------------------------------------ */
/* 実行本体                                                            */
/* ------------------------------------------------------------------ */

function nowStamp() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return (
    `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-` +
    `${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
  );
}

function percentile(values, p) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index] ?? 0;
}

function describeState(state) {
  return JSON.stringify({
    status: state.status,
    turnNumber: state.turnNumber,
    currentTurnPlayerId: state.currentTurnPlayerId,
    deck: state.deck.length,
    discard: state.discardPile.length,
    hands: handCounts(state),
  });
}

function printPlan(options, mode, prodLike, playerNames) {
  console.log("== 実行計画（ドライラン）==");
  console.log(`base=${options.baseUrl}`);
  console.log(`prod-like=${prodLike ? "yes" : "no"}  mode=${mode}`);
  console.log(`players(${playerNames.length})=${playerNames.join(" / ")}`);
  const baseRequests = 3 * playerNames.length + 2;
  console.log(
    `flow: POST /player/setup ×${playerNames.length} → POST /?index(create_room) → POST /?index(join_by_code) ×${playerNames.length - 1}`,
  );
  console.log(`      → GET /rooms/<code> ×${playerNames.length} → POST /rooms/<code>(start_game)`);
  console.log("      → GET /game/<code>.data / POST /game/<code>.data（1 操作 = 2 リクエスト）");
  console.log(
    `max-actions=${options.maxActions} draw-policy=${options.drawPolicy} seed=${options.seed}`,
  );
  console.log("all requests: x-e2e: 1（サーバが payload.e2e=true / session_id='e2e' を付ける）");
  console.log(
    `DB 検証: ${options.databaseUrl ? "on（action_id / seq / ログ行数）" : "off（DATABASE_URL 未設定）"}`,
  );
  console.log(
    `後始末: ${options.cleanup ? "rooms / players を削除（ログは残す）" : "--keep-data のため削除しない"}`,
  );
  console.log(
    `見込み: リクエスト ~${options.maxActions * 2 + baseRequests} 件（上限時）。第1段の実測では 2 人戦 avg 47.1 操作 → 約 ${baseRequests + 94} 件（2 人時）`,
  );
  console.log(
    "見込みログ: 第1段 seed=4242 の 50 試合平均で game_events 112.9 行 / ui_events 47.1 行（1 試合あたり）",
  );
  console.log(
    "何も送信していません。実行するには --execute（本番は E2E_ALLOW_PROD=1 と --confirm-prod）を付けてください。",
  );
}

export async function runOnce(options, players, prodLike) {
  const recorder = [];
  const timestamp = Date.now();
  const playerCount = options.players ?? 2;
  const playerKeys = PLAYER_KEYS.slice(0, playerCount);
  const names = Object.fromEntries(playerKeys.map((key) => [key, `e2e-${key}-${timestamp}`]));
  for (const key of playerKeys) {
    players[key] = new PlayerHttp({
      baseUrl: options.baseUrl,
      displayName: names[key],
      timeoutMs: options.timeoutMs,
      recorder,
      tag: key.toUpperCase(),
    });
  }

  const anomalies = [];
  const actions = [];
  const sentActionIds = [];
  const clientErrorLog = [];
  const startedAt = Date.now();
  let roomCode = null;
  let gameId = null;
  let finalState = null;
  let expectedSignature = null;
  let zeroHandProblem = null;
  let stalled = null;

  const fail = (kind, message) => anomalies.push({ kind, message });

  const originalRandom = Math.random;
  Math.random = createSeededRandom(options.seed);

  try {
    // 1) プレイヤー作成
    for (const key of playerKeys) {
      const player = players[key];
      const { response, error } = await player.request("POST", "/player/setup", {
        form: { displayName: player.displayName },
        tag: `${key}-setup`,
      });
      if (error) throw new Error(`player/setup (${key}) が失敗しました: ${error}`);
      if (response.status !== 302 && response.status !== 303) {
        throw new Error(
          `player/setup (${key}) が ${response.status} を返しました: ${await player.text(response)}`,
        );
      }
      await player.discard(response);
      if (player.jar.size() === 0)
        throw new Error(`player/setup (${key}) でセッション Cookie が返りませんでした`);
    }

    // 2) 部屋作成（A）
    {
      const { response, error } = await players.a.request("POST", "/?index", {
        form: { intent: "create_room" },
        tag: "create-room",
      });
      if (error) throw new Error(`create_room が失敗しました: ${error}`);
      if (response.status !== 302 && response.status !== 303) {
        throw new Error(
          `create_room が ${response.status} を返しました: ${await players.a.text(response)}`,
        );
      }
      roomCode = extractRoomCode(locationPathOf(response, options.baseUrl));
      await players.a.discard(response);
      if (!roomCode) throw new Error("create_room の Location からルームコードを取れませんでした");
      console.log(`room=${roomCode}（作成: ${players.a.displayName}）`);
    }

    // 3) 参加（2 人目以降）
    for (const key of playerKeys.slice(1)) {
      const player = players[key];
      const { response, error } = await player.request("POST", "/?index", {
        form: { intent: "join_by_code", code: roomCode },
        tag: `${key}-join`,
      });
      if (error) throw new Error(`join_by_code (${key}) が失敗しました: ${error}`);
      if (response.status !== 302 && response.status !== 303) {
        throw new Error(
          `join_by_code (${key}) が ${response.status} を返しました: ${await player.text(response)}`,
        );
      }
      await player.discard(response);
      console.log(`join=${player.displayName}`);
    }

    // 4) 待機室を全員が開く（参加の確定とメンバー確認）
    for (const key of playerKeys) {
      const player = players[key];
      const { response, error } = await player.request("GET", `/rooms/${roomCode}`, {
        tag: `${key}-room`,
      });
      if (error) throw new Error(`GET /rooms/${roomCode} (${key}) が失敗しました: ${error}`);
      if (response.status !== 200) {
        throw new Error(
          `GET /rooms/${roomCode} (${key}) が ${response.status} を返しました: ${await player.text(response)}`,
        );
      }
      await player.discard(response);
    }

    // 5) 開始（オーナーの A）
    {
      const { response, error } = await players.a.request("POST", `/rooms/${roomCode}`, {
        form: { intent: "start_game" },
        tag: "start-game",
      });
      if (error) throw new Error(`start_game が失敗しました: ${error}`);
      if (response.status !== 302 && response.status !== 303) {
        throw new Error(
          `start_game が ${response.status} を返しました: ${await players.a.text(response)}`,
        );
      }
      await players.a.discard(response);
    }

    // 6) 初期状態
    const stateUrl = `/game/${roomCode}.data`;
    const fetchState = async (tag) => {
      const { response, error } = await players.a.request("GET", stateUrl, { tag, kind: "state" });
      if (error) throw new Error(`${tag}: GET ${stateUrl} が失敗しました: ${error}`);
      if (response.status !== 200) {
        throw new Error(
          `${tag}: GET ${stateUrl} が ${response.status} を返しました: ${await players.a.text(response)}`,
        );
      }
      const decoded = await UNSAFE_decodeViaTurboStream(response.body, globalThis);
      const picked = pickGameRouteData(decoded?.value);
      if (!picked) throw new Error(`${tag}: loaderData に game が見つかりません`);
      return picked.data;
    };

    let loaderData = await fetchState("state-0");
    if (!loaderData.game) throw new Error("ゲームが開始されていません（loaderData.game が null）");
    gameId = loaderData.game.id;
    players.a.playerId = loaderData.me.playerId;
    const statePlayers = loaderData.game.state.players ?? [];
    if (statePlayers.length !== playerKeys.length) {
      fail("participants", `参加者が ${statePlayers.length} 人です（期待 ${playerKeys.length}）`);
    }
    for (const key of playerKeys.slice(1)) {
      const entry = statePlayers.find((p) => p.displayName === players[key].displayName);
      if (!entry) throw new Error(`state.players に ${players[key].displayName} が見つかりません`);
      players[key].playerId = entry.playerId;
    }

    const abilitiesByName = new Map((loaderData.abilities ?? []).map((a) => [a.name, a]));
    console.log(`game=${gameId} players=${statePlayers.map((p) => p.displayName).join(" / ")}`);

    let state = loaderData.game.state;
    finalState = state;
    expectedSignature = cardSignature(state);
    const initialTotal = totalCardCount(state);
    if (initialTotal !== DECK_CARD_COUNT) {
      fail("card_conservation", `初期状態が ${DECK_CARD_COUNT} 枚ではありません: ${initialTotal}`);
    }

    // 7) 決着まで自動操作
    let sameTurnStreak = 0;
    let previousActor = null;

    for (let index = 1; index <= options.maxActions; index++) {
      if (state.status !== "playing") break;
      const actor = state.currentTurnPlayerId;
      const player =
        playerKeys.map((key) => players[key]).find((candidate) => candidate.playerId === actor) ??
        null;
      if (!player) {
        fail("turn_owner", `手番の playerId が参加者にありません: ${actor}`);
        break;
      }

      const turnBefore = state.turnNumber;
      let action = chooseAction(state, abilitiesByName, { drawPolicy: options.drawPolicy });
      let actionId = globalThis.crypto.randomUUID();
      let failure = null;
      let succeeded = false;

      // 4xx は「不正操作」として記録し、別の手に切り替えて続行する。
      // 5xx はサーバー異常なので即座に止める（5xx=0 が合格条件）。
      for (let attempt = 0; attempt < 2; attempt++) {
        const form = { intent: action.type, actionId };
        if (action.type === "play") {
          form.cardId = action.cardId;
          if (action.targetCardId) form.targetCardId = action.targetCardId;
          if (action.targetPlayerId) form.targetPlayerId = action.targetPlayerId;
        }

        const { response, error } = await player.request("POST", stateUrl, { form, tag: "action" });
        if (error) {
          failure = {
            kind: "http_error",
            message: `#${index} ${action.type} が失敗しました: ${error}`,
          };
          break;
        }
        const status = response.status;
        const bodyText = status >= 400 ? await player.text(response) : "";
        await player.discard(response);

        if (status >= 500) {
          failure = {
            kind: "server_error",
            message: `#${index} ${action.type} が ${status} を返しました: ${bodyText}`,
          };
          break;
        }
        if (status < 400) {
          succeeded = true;
          sentActionIds.push(actionId);
          break;
        }

        const rejected = {
          index,
          attempt,
          type: action.type,
          status,
          body: bodyText.slice(0, 200),
        };
        clientErrorLog.push(rejected);
        console.log(
          `  #${index} ${action.type} が ${status}（不正操作として記録し、別の手に切り替えます）`,
        );

        const fallback = fallbackActionFor(state, action);
        if (!fallback) {
          failure = {
            kind: "invalid_action",
            message: `#${index} ${action.type} が ${status} を返し、代替の手もありません: ${bodyText}`,
          };
          break;
        }
        action = fallback;
        actionId = globalThis.crypto.randomUUID();
      }

      if (!succeeded) {
        if (failure) fail(failure.kind, failure.message);
        break;
      }

      loaderData = await fetchState(`state-${index}`);
      const next = loaderData.game.state;
      actions.push({
        index,
        actionId,
        actor,
        type: action.type,
        cardId: action.cardId,
        targetCardId: action.targetCardId,
        targetPlayerId: action.targetPlayerId,
        turnBefore,
        turnAfter: next.turnNumber,
        statusAfter: next.status,
        handCounts: handCounts(next),
        totalCards: totalCardCount(next),
      });

      // カード保存則
      const conservation = checkCardConservation(next, expectedSignature);
      if (conservation) fail("card_conservation", `#${index}: ${conservation}`);

      // 手番の進み方（第1段と同じ規則）
      const turnEnded = next.turnNumber > turnBefore;
      if (action.type === "pass" && !turnEnded) {
        fail("turn_not_advanced", `#${index}: pass なのに turnNumber が増えていません`);
      }
      if (action.type === "draw" && next.hasDrawnThisTurn === true && turnEnded) {
        fail("turn_not_advanced", `#${index}: 引けたのに turnNumber が増えています`);
      }
      if (action.type === "draw" && next.hasDrawnThisTurn !== true && !turnEnded) {
        fail("turn_not_advanced", `#${index}: 引けなかったのにターンが送られていません`);
      }
      if (action.type === "play" && !turnEnded) {
        sameTurnStreak = previousActor === actor ? sameTurnStreak + 1 : 1;
        if (sameTurnStreak > STALL_LIMIT) {
          stalled = `同じ手番が ${STALL_LIMIT} 操作を超えて続いています（extraTurn の無限連鎖の疑い）`;
          fail("turn_stall", stalled);
        }
      } else if (action.type === "play") {
        sameTurnStreak = 0;
      }
      previousActor = actor;

      state = next;
      finalState = next;
      if (anomalies.length > 0) break;
    }

    // 8) 終了判定
    if (finalState.status === "playing") {
      fail(
        "unfinished",
        `${options.maxActions} 操作以内に決着しませんでした（${describeState(finalState)}）`,
      );
    }
    zeroHandProblem = checkZeroHands(finalState);
    if (zeroHandProblem) fail("zero_hand_not_finished", zeroHandProblem);
  } finally {
    Math.random = originalRandom;
  }

  const elapsedMs = Date.now() - startedAt;
  const statuses = recorder.map((r) => r.status);
  const msValues = recorder.map((r) => r.ms);
  const serverErrors = statuses.filter((s) => s >= 500).length;
  const clientErrors = statuses.filter((s) => s >= 400 && s < 500).length;
  const winnerName =
    finalState?.winnerPlayerId && finalState?.players
      ? (finalState.players.find((p) => p.playerId === finalState.winnerPlayerId)?.displayName ??
        null)
      : null;

  const summary = {
    startedAt: new Date(startedAt).toISOString(),
    baseUrl: options.baseUrl,
    prodLike,
    roomCode,
    gameId,
    players: names,
    playerIds: Object.fromEntries(playerKeys.map((key) => [key, players[key].playerId])),
    playerCount: playerKeys.length,
    actions: actions.length,
    maxActions: options.maxActions,
    status: finalState?.status ?? null,
    winnerPlayerId: finalState?.winnerPlayerId ?? null,
    winner: winnerName,
    turnNumber: finalState?.turnNumber ?? null,
    requests: recorder.length,
    latencyMs: {
      p50: Math.round(percentile(msValues, 50)),
      p95: Math.round(percentile(msValues, 95)),
      max: Math.round(Math.max(0, ...msValues)),
    },
    http5xx: serverErrors,
    http4xx: clientErrors,
    clientErrors: clientErrorLog,
    cards: {
      total: finalState ? totalCardCount(finalState) : null,
      expected: DECK_CARD_COUNT,
      signatureStable: expectedSignature ? cardSignature(finalState) === expectedSignature : null,
    },
    actionIds: sentActionIds,
    actionsLog: actions,
    anomalies,
    elapsedMs,
  };

  return summary;
}

/* ------------------------------------------------------------------ */
/* DB 検証と後始末                                                      */
/* ------------------------------------------------------------------ */

async function withDb(databaseUrl, fn) {
  const { default: postgres } = await import("postgres");
  const sql = postgres(databaseUrl, {
    ssl: "require",
    prepare: false,
    max: 1,
    connect_timeout: 10,
  });
  try {
    return await fn(sql);
  } finally {
    await sql.end();
  }
}

export async function verifyInDatabase(databaseUrl, gameId, sentActionIds) {
  return withDb(databaseUrl, async (sql) => {
    const seqRows = await sql`
      select (payload->>'seq')::int as seq
        from game_events
       where game_id = ${gameId} and payload ? 'seq'
       order by 1`;
    const seq = verifySeqContinuity(seqRows.map((r) => Number(r.seq)));

    const typeRows = await sql`
      select type, count(*)::int as n
        from game_events
       where game_id = ${gameId}
       group by type
       order by type`;

    const uiRows = await sql`
      select distinct action_id
        from ui_events
       where game_id = ${gameId} and session_id = 'e2e' and action_id is not null`;
    const gameRows = await sql`
      select distinct payload->>'actionId' as action_id
        from game_events
       where game_id = ${gameId} and payload ? 'actionId'`;
    const matched = compareActionIds(
      sentActionIds,
      uiRows.map((r) => r.action_id),
      gameRows.map((r) => r.action_id),
    );

    const markingRows = await sql`
      select
        (select count(*)::int from game_events
          where game_id = ${gameId}
            and type in ('card_played','card_drawn','turn_passed','ability_triggered',
                         'target_selected','card_given','card_discarded','win_checked','win_declined')
            and coalesce((payload->>'e2e')::boolean, false) = false) as game_without_e2e,
        (select count(*)::int from ui_events
          where game_id = ${gameId} and session_id is distinct from 'e2e') as ui_without_session`;

    const totals = await sql`
      select
        (select count(*)::int from game_events where game_id = ${gameId}) as game_events,
        (select count(*)::int from ui_events where game_id = ${gameId}) as ui_events`;

    return {
      seq,
      actionIds: matched,
      gameEventsByType: typeRows.map((r) => ({ type: r.type, count: Number(r.n) })),
      e2eMarking: {
        gameWithoutE2e: Number(markingRows[0]?.game_without_e2e ?? 0),
        uiWithoutSession: Number(markingRows[0]?.ui_without_session ?? 0),
      },
      logRows: {
        gameEvents: Number(totals[0]?.game_events ?? 0),
        uiEvents: Number(totals[0]?.ui_events ?? 0),
      },
    };
  });
}

export async function cleanupE2EData(databaseUrl) {
  return withDb(databaseUrl, async (sql) => {
    const rooms = await sql`
      delete from rooms r using players p
       where p.id = r.owner_player_id and p.display_name like 'e2e-%'
      returning r.id`;
    const players = await sql`
      delete from players where display_name like 'e2e-%' returning id`;
    const counts = await sql`
      select (select count(*)::int from rooms) as rooms,
             (select count(*)::int from players) as players,
             (select count(*)::int from games) as games,
             (select count(*)::int from game_events) as game_events,
             (select count(*)::int from ui_events) as ui_events`;
    return {
      deletedRooms: rooms.length,
      deletedPlayers: players.length,
      remaining: counts[0],
    };
  });
}

/* ------------------------------------------------------------------ */
/* ロック（1 回だけ実行するための事故防止）                             */
/* ------------------------------------------------------------------ */

function readLock() {
  if (!existsSync(LOCK_PATH)) return null;
  try {
    const raw = JSON.parse(readFileSync(LOCK_PATH, "utf8"));
    const startedAt = Number(raw.startedAt ?? 0);
    const ageMs = Date.now() - startedAt;
    return { startedAt, ageMs, baseUrl: raw.baseUrl ?? "" };
  } catch {
    return null;
  }
}

function acquireLock(options) {
  mkdirSync(OUT_DIR, { recursive: true });
  if (!options.force) {
    const lock = readLock();
    if (lock && lock.ageMs < LOCK_TTL_MS) {
      throw new Error(
        `直近 ${Math.round(lock.ageMs / 1000)} 秒前に実行が開始されています（${lock.baseUrl}）。二重実行を避けるため拒否しました。意図して再実行するなら --force を付けてください。`,
      );
    }
  }
  writeFileSync(
    LOCK_PATH,
    JSON.stringify({ startedAt: Date.now(), baseUrl: options.baseUrl, pid: process.pid }, null, 2),
    "utf8",
  );
}

function releaseLock() {
  try {
    rmSync(LOCK_PATH, { force: true });
  } catch {
    // 残っても TTL で無視される
  }
}

/* ------------------------------------------------------------------ */
/* 出力                                                                */
/* ------------------------------------------------------------------ */

function printSummary(summary, db) {
  console.log("");
  console.log("== 結果 ==");
  console.log(`game=${summary.gameId} room=${summary.roomCode} base=${summary.baseUrl}`);
  console.log(`players=${Object.values(summary.players).join(" / ")}`);
  console.log(
    `actions=${summary.actions}（上限 ${summary.maxActions}） status=${summary.status} ` +
      `winner=${summary.winner ?? "-"} turn=${summary.turnNumber}`,
  );
  console.log(
    `requests=${summary.requests} latency(p50=${summary.latencyMs.p50}ms p95=${summary.latencyMs.p95}ms max=${summary.latencyMs.max}ms)`,
  );
  console.log(`http: 5xx=${summary.http5xx} 4xx=${summary.http4xx}`);
  if (summary.clientErrors.length > 0) {
    console.log(
      `4xx の内容: ${summary.clientErrors
        .map((e) => `#${e.index} ${e.type}=${e.status}`)
        .join(" ")}（不正操作として記録し、代替の手で続行）`,
    );
  }
  console.log(
    `cards: total=${summary.cards.total}/${summary.cards.expected} signatureStable=${summary.cards.signatureStable}`,
  );

  if (db) {
    console.log(
      `seq: ${db.seq.ok ? "OK" : "NG"} 1..${db.seq.total}${db.seq.problems.length ? ` ${db.seq.problems.join(" / ")}` : ""}`,
    );
    const ids = db.actionIds;
    console.log(
      `action_id: sent=${ids.sent} ui=${ids.ui} game=${ids.game} ${ids.ok ? "一致" : "不一致"} ` +
        `missingUi=${ids.missingInUi.length} missingGame=${ids.missingInGame.length}`,
    );
    console.log(
      `e2e マーカー: game_events欠落=${db.e2eMarking.gameWithoutE2e} ui_events(session_id≠e2e)=${db.e2eMarking.uiWithoutSession}`,
    );
    console.log(
      `ログ行数（この試合）: game_events=${db.logRows.gameEvents} ui_events=${db.logRows.uiEvents}`,
    );
    console.log(
      `game_events 内訳: ${db.gameEventsByType.map((r) => `${r.type}=${r.count}`).join(" ")}`,
    );
  } else {
    console.log("seq / action_id / ログ行数: 未実施（DATABASE_URL を渡すと検証します）");
  }

  console.log(`elapsed=${(summary.elapsedMs / 1000).toFixed(1)}s`);
  if (summary.anomalies.length > 0) {
    console.log("anomalies:");
    for (const anomaly of summary.anomalies)
      console.log(`  - [${anomaly.kind}] ${anomaly.message}`);
  } else {
    console.log("anomalies=0");
  }
}

/* ------------------------------------------------------------------ */
/* main                                                               */
/* ------------------------------------------------------------------ */

async function main(argv = process.argv.slice(2), env = process.env) {
  const options = parseArgs(argv, env);
  if (options.help) {
    console.log(HELP);
    return 0;
  }

  const prodLike = isProdLikeUrl(options.baseUrl);
  const mode = decideRunMode({
    execute: options.execute,
    confirmProd: options.confirmProd,
    allowProd: env.E2E_ALLOW_PROD === "1",
    prodLike,
  });
  const plannedNames = PLAYER_KEYS.slice(0, options.players).map((key) => `e2e-${key}-<ts>`);

  if (mode.mode === "refuse") {
    console.error(`拒否: ${mode.reason}`);
    return 2;
  }
  if (mode.mode === "dry") {
    printPlan(options, mode.mode, prodLike, plannedNames);
    if (mode.reason) console.log(`(${mode.reason})`);
    return 0;
  }

  acquireLock(options);
  let summary = null;
  let dbReport = null;
  let cleanupReport = null;
  try {
    summary = await runOnce(options, {}, prodLike);

    if (options.databaseUrl && summary.gameId) {
      console.log("DB 検証中...");
      dbReport = await verifyInDatabase(options.databaseUrl, summary.gameId, summary.actionIds);
    }

    if (options.databaseUrl && options.cleanup) {
      console.log("検証データを削除中（ログは残す）...");
      cleanupReport = await cleanupE2EData(options.databaseUrl);
    }
  } finally {
    releaseLock();
  }

  printSummary(summary, dbReport);
  if (cleanupReport) {
    const r = cleanupReport.remaining;
    console.log(
      `cleanup: rooms -${cleanupReport.deletedRooms} players -${cleanupReport.deletedPlayers} ` +
        `→ rooms=${r.rooms} players=${r.players} games=${r.games} game_events=${r.game_events} ui_events=${r.ui_events}`,
    );
  } else if (options.databaseUrl) {
    console.log("cleanup: --keep-data のため削除していません");
  } else {
    console.log(
      "cleanup: DATABASE_URL 未設定のため未実施（rooms / players を手で確認してください）",
    );
  }

  const outPath = options.jsonPath ?? resolve(OUT_DIR, `run-${nowStamp()}.json`);
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(
    outPath,
    JSON.stringify({ summary, db: dbReport, cleanup: cleanupReport }, null, 2),
    "utf8",
  );
  console.log(`json=${outPath}`);

  const failed =
    summary.http5xx > 0 ||
    summary.anomalies.length > 0 ||
    (dbReport ? !dbReport.seq.ok || !dbReport.actionIds.ok : false);
  return failed ? 1 : 0;
}

const isMain =
  typeof process.argv[1] === "string" &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) {
  main()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    });
}
