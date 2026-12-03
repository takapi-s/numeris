import { expect, test } from "@playwright/test";
import { createRoom, setupPlayer, stamp, startGame } from "./helpers";

/**
 * 段階2〜4（open-rules / close-rules / toggle-bgm / leave-room / create-room /
 * join-by-code / open-room / start-game）の UI 導線。
 *
 * ローカル専用（`E2E_ALLOW_PROD` は使わない）。記録された `control_id` と payload は
 * DB を見ないと確定しないので、ここでは「押した結果として画面が期待どおり変わる」ことだけを
 * 固定する。ログの突合はデプロイ後に `ui_events` を見て行う。
 */
test("ロビー→待機室→ゲームの主要操作が通る（段階2〜4）", async ({ browser }) => {
  const s = stamp();
  const ctxA = await browser.newContext();
  const ctxB = await browser.newContext();
  const a = await ctxA.newPage();
  const b = await ctxB.newPage();

  try {
    await setupPlayer(a, `e2e-a-${s}`);
    await a.goto("/");

    // join-by-code の失敗（存在しないコード）。理由が画面に出ること。
    const joinForm = a.locator('form:has(input[name="code"])');
    await joinForm.locator("input[name=code]").fill("ZZZZZZ");
    await joinForm.locator("button[type=submit]").click();
    await expect(a.locator('[role="alert"]')).toContainText("見つかりません");

    // create-room
    const code = await createRoom(a);

    // toggle-bgm（待機室）。aria-pressed が反転し、押した後の状態が残る前提を UI でも確認する。
    const toggle = a.locator('[data-testid="bgm-toggle"]');
    const before = await toggle.getAttribute("aria-pressed");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-pressed", before === "true" ? "false" : "true");

    // open-room（ロビーの一覧から参加）。SPA 遷移で待機室へ入る。
    await setupPlayer(b, `e2e-b-${s}`);
    await b.goto("/");
    await b
      .locator("li", { hasText: `Room #${code}` })
      .locator("button", { hasText: "参加" })
      .click();
    await expect(b).toHaveURL(new RegExp(`/rooms/${code}$`));
    await expect(b.locator("body")).toContainText(`Room #${code}`);

    // start-game（オーナー）
    await startGame(a, code);

    // open-rules → close-rules
    await a.getByRole("button", { name: "ルール", exact: true }).click();
    await expect(a.locator('[data-testid="ability-list"]')).toBeVisible();
    await a.locator('button:has-text("閉じる")').click();
    await expect(a.locator('[data-testid="ability-list"]')).toHaveCount(0);

    // leave-room（対戦中）: 確認ダイアログ → ロビーへ戻る
    await a.locator('[data-testid="leave-button"]').click();
    await expect(a.locator('[data-testid="leave-confirm"]')).toBeVisible();
    await a.locator('[data-testid="leave-confirm-ok"]').click();
    await expect(a).toHaveURL(/\/$/);
  } finally {
    await ctxA.close();
    await ctxB.close();
  }
});
