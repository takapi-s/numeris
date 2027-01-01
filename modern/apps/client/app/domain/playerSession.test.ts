import { describe, expect, it } from "vitest";
import { commitSession, getSession } from "../lib/session.server";
import { PlayerService } from "./PlayerService";
import type { PlayerRepository } from "./repositories/PlayerRepository";

const env = { SESSION_SECRET: "numeris-test-secret-0123456789abcdef" };

/** 実際の Cookie 署名を通したセッション Cookie を作る（偽物の header を渡さない）。 */
async function sessionCookie(player: { playerId?: string; displayName?: string }) {
  const session = await getSession(new Request("https://numeris.test/"), env);
  if (player.playerId) session.set("playerId", player.playerId);
  if (player.displayName) session.set("displayName", player.displayName);
  return commitSession(session, env);
}

function requestWithCookie(cookie: string) {
  return new Request("https://numeris.test/", { headers: { Cookie: cookie } });
}

function repositoryReturning(row: { id: string; displayName: string; wins?: number } | null) {
  return {
    getPlayerById: async () => row,
  } as unknown as PlayerRepository;
}

async function captureThrown(fn: () => Promise<unknown>): Promise<Response> {
  try {
    await fn();
  } catch (error) {
    if (error instanceof Response) return error;
    throw error;
  }
  throw new Error("expected a thrown Response, but nothing was thrown");
}

describe("PlayerService.resolvePlayer", () => {
  it("sends a session whose player row is gone to /player/setup?reset=1 instead of failing", async () => {
    const cookie = await sessionCookie({ playerId: "0f1f5a4e-deleted", displayName: "ghost" });
    const service = new PlayerService(repositoryReturning(null), env);

    const response = await captureThrown(() => service.resolvePlayer(requestWithCookie(cookie)));

    expect(response.status).toBe(302);
    expect(response.headers.get("Location")).toBe("/player/setup?reset=1");
  });

  it("expires the stale cookie so the visitor can recover", async () => {
    const cookie = await sessionCookie({ playerId: "0f1f5a4e-deleted", displayName: "ghost" });
    const service = new PlayerService(repositoryReturning(null), env);

    const response = await captureThrown(() => service.resolvePlayer(requestWithCookie(cookie)));

    const setCookie = response.headers.get("Set-Cookie") ?? "";
    expect(setCookie).toContain("__numeris=");
    expect(setCookie).toContain("Max-Age=0");
  });

  it("returns the DB player for a session that still points at a real row", async () => {
    const cookie = await sessionCookie({ playerId: "p-1", displayName: "old name" });
    const service = new PlayerService(
      repositoryReturning({ id: "p-1", displayName: "new name", wins: 3 }),
      env,
    );

    await expect(service.resolvePlayer(requestWithCookie(cookie))).resolves.toEqual({
      playerId: "p-1",
      displayName: "new name",
      wins: 3,
    });
  });

  it("defaults wins to 0 when the row has no wins column value", async () => {
    const cookie = await sessionCookie({ playerId: "p-1", displayName: "name" });
    const service = new PlayerService(repositoryReturning({ id: "p-1", displayName: "name" }), env);

    await expect(service.resolvePlayer(requestWithCookie(cookie))).resolves.toEqual({
      playerId: "p-1",
      displayName: "name",
      wins: 0,
    });
  });

  it("returns null when there is no session at all", async () => {
    const service = new PlayerService(repositoryReturning(null), env);

    await expect(service.resolvePlayer(new Request("https://numeris.test/"))).resolves.toBeNull();
  });
});

describe("PlayerService.requirePlayer", () => {
  it("uses the same recovery path for routes that require a player", async () => {
    const cookie = await sessionCookie({ playerId: "0f1f5a4e-deleted", displayName: "ghost" });
    const service = new PlayerService(repositoryReturning(null), env);

    const response = await captureThrown(() => service.requirePlayer(requestWithCookie(cookie)));

    expect(response.status).toBe(302);
    expect(response.headers.get("Location")).toBe("/player/setup?reset=1");
  });

  it("still sends a visitor without a session to the plain setup form", async () => {
    const service = new PlayerService(repositoryReturning(null), env);

    const response = await captureThrown(() =>
      service.requirePlayer(new Request("https://numeris.test/")),
    );

    expect(response.status).toBe(302);
    expect(response.headers.get("Location")).toBe("/player/setup");
  });
});
