import { describe, expect, it } from "vitest";
import { toIntentResponse } from "./intentErrors";

function captureResponse(fn: () => never): Response {
  try {
    fn();
  } catch (error) {
    if (error instanceof Response) return error;
    throw error;
  }
  throw new Error("toIntentResponse did not throw");
}

function captureThrown(fn: () => never): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }
  throw new Error("toIntentResponse did not throw");
}

describe("toIntentResponse", () => {
  it("turns a rule violation into 400 with a message the player can act on", async () => {
    const response = captureResponse(() => toIntentResponse(new Error("Cannot play this card")));

    expect(response.status).toBe(400);
    expect(await response.text()).toContain("そのカードは出せません");
  });

  it("maps an out-of-turn action to 400", async () => {
    const response = captureResponse(() => toIntentResponse(new Error("Not your turn")));

    expect(response.status).toBe(400);
    expect(await response.text()).toContain("手番ではありません");
  });

  it("maps an unknown card id to 400", async () => {
    const response = captureResponse(() => toIntentResponse(new Error("Card not in hand")));

    expect(response.status).toBe(400);
    expect(await response.text()).toContain("手札にありません");
  });

  it("keeps unexpected errors as 500 by rethrowing the original error", () => {
    const original = new Error("connection reset");
    const thrown = captureThrown(() => toIntentResponse(original));

    expect(thrown).toBe(original);
  });

  it("passes an existing Response through unchanged", () => {
    const original = new Response("Room not found", { status: 404 });
    const thrown = captureThrown(() => toIntentResponse(original));

    expect(thrown).toBe(original);
  });
});
