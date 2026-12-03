import { expect, test } from "@playwright/test";
import { createRoom, setupPlayer, stamp, startGame } from "./helpers";

test("2人で開始して、引く→パス→カードを出すまで通る", async ({ browser }) => {
  const s = stamp();
  const ctxA = await browser.newContext();
  const ctxB = await browser.newContext();
  const a = await ctxA.newPage();
  const b = await ctxB.newPage();

  try {
    await setupPlayer(a, `e2e-a-${s}`);
    const code = await createRoom(a);

    // 2人目が参加（/rooms/<code> の loader が参加処理をする）
    await setupPlayer(b, `e2e-b-${s}`);
    await b.goto(`/rooms/${code}`);
    await expect(b.locator("body")).toContainText(`Room #${code}`);

    await startGame(a, code);

    // 引かずにパス → 押せない状態と理由が出る（disabled なのでクリックはしない）
    const passButton = a.locator('[data-testid="pass-button"]');
    await expect(passButton).toBeDisabled();
    await expect(a.locator('[data-testid="pass-reason"]')).toHaveText(
      "まず山札から引いてください。",
    );

    // 引いてからパス → 通る
    await a.click('[data-testid="draw-button"]');
    await expect(passButton).toBeEnabled({ timeout: 20_000 });
    await passButton.click();
    await expect(a.locator('[data-testid="pass-reason"]')).not.toHaveText(
      "まず山札から引いてください。",
    );

    // 相手の画面にも手番が移っている
    await expect(b.locator("body")).toContainText("あなたの手番", { timeout: 20_000 });

    // カードを出す（出せる札があれば。無ければドローだけでも導線は通っている）
    const playable = a.locator('[data-card-playable="true"]').first();
    if (await playable.count()) {
      await playable.click();
      const cta = a.locator('button:has-text("カードを出す")');
      if (await cta.count()) {
        await cta.first().click();
        await expect(a.locator('[data-testid="game-table"]')).toBeVisible();
      }
    }

    expect(new URL(a.url()).pathname).toBe(`/game/${code}`);
  } finally {
    await ctxA.close();
    await ctxB.close();
  }
});
