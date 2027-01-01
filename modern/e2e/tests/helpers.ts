import { expect, type Page } from "@playwright/test";

export const stamp = () => Date.now().toString().slice(-8);

/** セッションを作る（/player/setup はニックネーム必須）。 */
export async function setupPlayer(page: Page, displayName: string): Promise<void> {
  await page.goto("/player/setup");
  await page.fill("input[name=displayName]", displayName);
  await page.click("button[type=submit]");
  await page.waitForURL((url) => !url.pathname.startsWith("/player/setup"), { timeout: 20_000 });
}

/** ロビーの「部屋を作る」を押して、できた部屋コードを返す。 */
export async function createRoom(page: Page): Promise<string> {
  await page.goto("/");
  const form = page.locator('form:has(input[name="intent"][value="create_room"])');
  await form.locator("button[type=submit]").click();
  await page.waitForURL(/\/rooms\/[A-Z0-9]{6}$/, { timeout: 20_000 });
  const code = new URL(page.url()).pathname.split("/").pop() ?? "";
  expect(code).toMatch(/^[A-Z0-9]{6}$/);
  return code;
}

/** 待機室の「対戦を開始」を押して、ゲーム画面へ移る。 */
export async function startGame(page: Page, code: string): Promise<void> {
  await page.goto(`/rooms/${code}`);
  const form = page.locator('form:has(input[name="intent"][value="start_game"])');
  await form.locator("button[type=submit]").click();
  await page.waitForURL(new RegExp(`/game/${code}$`), { timeout: 30_000 });
}
