import { expect, test } from "@playwright/test";

/**
 * `POST /api/ui-events` の生存確認。
 * エンドポイント未デプロイの環境では 404/405 が返るので、その場合だけ skip する。
 */
test("POST /api/ui-events が受理される（未デプロイなら skip）", async ({ request, baseURL }) => {
  const response = await request.post(`${baseURL}/api/ui-events`, {
    data: {
      events: [
        {
          screen: "game",
          controlId: "e2e-probe",
          actionId: `e2e-${Date.now()}`,
          payload: { note: "e2e probe" },
        },
      ],
    },
  });

  if (response.status() === 405 || response.status() === 404) {
    test.skip(true, `エンドポイント未デプロイ（status ${response.status()}）`);
  }

  expect(response.status()).toBe(200);
  const body = await response.json();
  expect(body.inserted).toBe(1);

  // 400 系のバリデーションも同時に確認する（21件）
  const tooMany = await request.post(`${baseURL}/api/ui-events`, {
    data: { events: Array.from({ length: 21 }, () => ({ screen: "game", controlId: "x" })) },
  });
  expect(tooMany.status()).toBe(400);
});
