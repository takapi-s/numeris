import { expect, test } from "@playwright/test";
import { createRoom, setupPlayer, stamp, startGame } from "./helpers";

/**
 * 段階1（select-card / select-target-card / select-target-player / cancel-selection）の UI 導線。
 * ローカル専用（E2E_ALLOW_PROD は使わない）。ログの内容は DB を見ないと確定しないため、
 * ここでは「操作した結果として画面が期待どおり変わる」ことだけを固定する。
 */
test("カードを選ぶ → Escape でキャンセルできる", async ({ browser }) => {
  const s = stamp();
  const ctxA = await browser.newContext();
  const ctxB = await browser.newContext();
  const a = await ctxA.newPage();
  const b = await ctxB.newPage();

  try {
    await setupPlayer(a, `e2e-a-${s}`);
    const code = await createRoom(a);
    await setupPlayer(b, `e2e-b-${s}`);
    await b.goto(`/rooms/${code}`);
    await startGame(a, code);

    // 出せる札を1枚選ぶ（選択中は CTA のラベルが「カードを出す」になる）
    const playable = a.locator('[data-card-playable="true"]').first();
    test.skip((await playable.count()) === 0, "出せる札が無い手札だった");
    // 未選択では操作ボタンを出さない（案内文だけ）
    await expect(a.locator('[data-testid="play-form"]')).toHaveCount(0);
    await expect(a.locator('[data-testid="playable-hint"]')).toContainText("あなたの手番");
    await playable.click();
    await expect(a.locator('button:has-text("カードを出す")')).toHaveCount(1);

    // Escape でキャンセル → 操作ボタンが消えて案内文に戻る
    await a.keyboard.press("Escape");
    await expect(a.locator('[data-testid="play-form"]')).toHaveCount(0);
    await expect(a.locator('[data-testid="playable-hint"]')).toContainText("あなたの手番");
  } finally {
    await ctxA.close();
    await ctxB.close();
  }
});
