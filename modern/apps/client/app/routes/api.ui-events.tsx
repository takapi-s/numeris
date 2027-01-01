import { db } from "@packages/db/client.server";
import { games, rooms, uiEvents } from "@packages/db/schemas";
import { inArray } from "drizzle-orm";
import { data } from "react-router";
import { PlayerService } from "../domain/PlayerService";
import { PlayerRepository } from "../domain/repositories/PlayerRepository";
import { parseUiEventBatch } from "../domain/uiEvents";
import type { Route } from "./+types/api.ui-events";

/**
 * ボタン操作ログの受け口。
 *
 * - 1リクエスト 20 件 / 16KB。超過は 400（黙って捨てない）
 * - `player_id` は**セッションから解決**（クライアントの値を信用しない）
 * - `room_id` / `game_id` は実在するものだけ入れる（FK 違反で 500 にしない）
 * - バッチの一部が不正なら全体を 400（検証は書き込み前）
 */
export async function action(args: Route.ActionArgs) {
  const env = args.context.cloudflare.env;
  if (args.request.method !== "POST") {
    return data({ error: "POST のみ受け付けます。" }, { status: 405 });
  }

  const raw = await args.request.text();
  const parsed = parseUiEventBatch(raw);
  if (!parsed.ok) {
    return data({ error: parsed.message }, { status: parsed.status });
  }

  const dbClient = db({ DATABASE_URL: env.HYPERDRIVE.connectionString });
  // E2E の操作は実ユーザーと区別できるように印を付ける（掃除を確実にするため）。
  const isE2E = args.request.headers.get("x-e2e") === "1";

  // セッション由来のプレイヤー（未ログインでも記録は受け付ける）
  let playerId: string | null = null;
  try {
    const me = await new PlayerService(new PlayerRepository(dbClient as never), env).requirePlayer(
      args.request,
    );
    playerId = me.playerId;
  } catch {
    playerId = null;
  }

  // 実在確認（存在しない id は null にして入れる）
  const roomIds = [...new Set(parsed.events.map((e) => e.roomId).filter((id): id is number => id !== null))];
  const gameIds = [...new Set(parsed.events.map((e) => e.gameId).filter((id): id is number => id !== null))];

  const existingRooms = roomIds.length
    ? await dbClient.select({ id: rooms.id }).from(rooms).where(inArray(rooms.id, roomIds))
    : [];
  const existingGames = gameIds.length
    ? await dbClient.select({ id: games.id }).from(games).where(inArray(games.id, gameIds))
    : [];
  const roomSet = new Set(existingRooms.map((row) => row.id));
  const gameSet = new Set(existingGames.map((row) => row.id));

  const rows = parsed.events.map((event) => ({
    roomId: event.roomId !== null && roomSet.has(event.roomId) ? event.roomId : null,
    gameId: event.gameId !== null && gameSet.has(event.gameId) ? event.gameId : null,
    playerId,
    sessionId: isE2E ? "e2e" : null,
    screen: event.screen,
    controlId: event.controlId,
    actionId: event.actionId,
    payload: {
      ...event.payload,
      e2e: isE2E ? true : undefined,
      clientSeq: event.clientSeq,
      // 実在しなかった id はログに残す（後で気づけるように）
      rejectedRoomId: event.roomId !== null && !roomSet.has(event.roomId) ? event.roomId : null,
      rejectedGameId: event.gameId !== null && !gameSet.has(event.gameId) ? event.gameId : null,
    },
  }));

  await dbClient.insert(uiEvents).values(rows);
  return data({ inserted: rows.length }, { status: 200 });
}

export function loader() {
  return data({ error: "POST のみ受け付けます。" }, { status: 405 });
}
