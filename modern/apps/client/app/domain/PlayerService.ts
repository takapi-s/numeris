import { redirect } from "react-router";
import { type SessionEnv, getSession } from "../lib/session.server";
import type { PlayerRepository } from "./repositories/PlayerRepository";

export class PlayerService {
  constructor(
    private readonly players: PlayerRepository,
    private readonly env: SessionEnv,
  ) {}

  async requirePlayer(request: Request) {
    const session = await getSession(request, this.env);
    const playerId = session.get("playerId");
    const displayName = session.get("displayName");
    if (!playerId || !displayName) {
      throw redirect("/player/setup");
    }
    return { playerId, displayName };
  }

  async ensurePlayerFromSession(request: Request) {
    const session = await getSession(request, this.env);
    const playerId = session.get("playerId");
    const displayName = session.get("displayName");
    if (!playerId || !displayName) return null;
    return { playerId, displayName };
  }
}
