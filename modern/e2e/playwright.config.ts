import { defineConfig } from "@playwright/test";

/**
 * 本番（または E2E_BASE_URL で指定した環境）に対して、実際のブラウザで
 * 「部屋作成 → 参加 → 開始 → 操作 → 勝敗」まで通す。
 *
 * - 検証データは e2e-a-* / e2e-b-* のニックネームで作る
 *   （後片付けは `node cleanup.mjs`。`e2e-%` で特定して削除し、実数を表示する）
 * - 本番 DB を汚さないため、workers は 1 に固定する
 */
/**
 * 既定はローカル（`wrangler dev` など）。本番に対して走らせるには
 * `E2E_ALLOW_PROD=1 E2E_BASE_URL=https://...` を明示する。
 * 本番 DB を汚さないための事故防止。
 */
const baseURL = process.env.E2E_BASE_URL ?? "http://localhost:5173";
if (/workers\.dev|numeris\./.test(baseURL) && process.env.E2E_ALLOW_PROD !== "1") {
  throw new Error(
    "本番らしき URL です。意図して実行するなら E2E_ALLOW_PROD=1 を付けてください。",
  );
}
export const IS_E2E_MARKED = true;

export default defineConfig({
  testDir: "./tests",
  timeout: 90_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  use: {
    baseURL,
    headless: true,
    viewport: { width: 1440, height: 900 },
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    // サーバ側で ui_events / game_events に payload.e2e=true と session_id=e2e を付ける。
    extraHTTPHeaders: { "x-e2e": "1" },
    launchOptions: {
      args: ["--no-sandbox"],
    },
  },
});
