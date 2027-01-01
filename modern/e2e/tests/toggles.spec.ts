import { expect, test } from "@playwright/test";
import { createRoom, setupPlayer, stamp, startGame } from "./helpers";

test("ロビー・ルーム・ゲームの3画面に BGM トグルがある", async ({ browser }) => {
  const s = stamp();
  const ctxA = await browser.newContext();
  const ctxB = await browser.newContext();
  const a = await ctxA.newPage();
  const b = await ctxB.newPage();

  try {
    await setupPlayer(a, `e2e-a-${s}`);
    // 1) ロビー
    await a.goto("/");
    await expect(a.locator('[data-testid="bgm-toggle"]')).toHaveCount(1);

    // 2) ルーム
    const code = await createRoom(a);
    await expect(a.locator('[data-testid="bgm-toggle"]')).toHaveCount(1);

    // 3) ゲーム
    await setupPlayer(b, `e2e-b-${s}`);
    await b.goto(`/rooms/${code}`);
    await startGame(a, code);
    await expect(a.locator('[data-testid="bgm-toggle"]')).toHaveCount(1);
  } finally {
    await ctxA.close();
    await ctxB.close();
  }
});
