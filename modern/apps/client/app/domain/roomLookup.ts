import { rooms } from "@packages/db/schemas";
import { eq } from "drizzle-orm";
import { isRoomCode, isRoomIdUuid } from "./roomCode";

/**
 * ルームの識別子（6 桁コード or 既存の UUID）から WHERE 条件を作る。
 * UUID の URL は後方互換のため残している。
 * どちらの形式でもない場合は 404 を返す。
 */
export function roomIdentifierCondition(identifier: string) {
  if (isRoomIdUuid(identifier)) return eq(rooms.publicId, identifier);
  if (isRoomCode(identifier)) return eq(rooms.code, identifier);
  throw new Response("Room not found", { status: 404 });
}
