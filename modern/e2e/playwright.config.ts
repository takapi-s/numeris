import { defineConfig } from "@playwright/test";

/**
 * 本番（または E2E_BASE_URL で指定した環境）に対して、実際のブラウザで
 * 「部屋作成 → 参加 → 開始 → 操作 → 勝敗」まで通す。
 *
 * - 検証データは e2e-a-* / e2e-b-* のニックネームで作る
 *   （後片付けは `node cleanup.mjs`。`e2e-%` で特定して削除し、実数を表示する）
 * - 本番 DB を汚さないため、workers は 1 に固定する
 */
const baseURL = process.env.E2E_BASE_URL ?? "https://numeris.pocky1111gm.workers.dev";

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
    launchOptions: {
      args: ["--no-sandbox"],
    },
  },
});
