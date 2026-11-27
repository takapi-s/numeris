import { roomPlayers, rooms } from "@packages/db/schemas";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { generateRoomCode } from "../roomCode";
import { roomIdentifierCondition } from "../roomLookup";
import type { DrizzleDB } from "../types";

/** コード衝突時の最大試行回数。31^6 通りあるので実質 1 回で決まる。 */
const MAX_CODE_ATTEMPTS = 5;

export class RoomRepository {
  constructor(private readonly db: DrizzleDB) {}

  async transaction<T>(fn: (tx: DrizzleDB) => Promise<T>) {
    return this.db.transaction(async (tx) => fn(tx as unknown as DrizzleDB));
  }

  async listRooms(limit = 50) {
    return this.db
      .select({
        id: rooms.id,
        publicId: rooms.publicId,
        code: rooms.code,
        status: rooms.status,
        createdAt: rooms.createdAt,
        selectedDeckId: rooms.selectedDeckId,
      })
      .from(rooms)
      .orderBy(desc(rooms.createdAt))
      .limit(limit);
  }

  /** 6 桁コードでも既存の UUID でも引ける。 */
  async getRoomByIdentifier(identifier: string) {
    const rows = await this.db
      .select({
        id: rooms.id,
        publicId: rooms.publicId,
        code: rooms.code,
        status: rooms.status,
        ownerPlayerId: rooms.ownerPlayerId,
        selectedDeckId: rooms.selectedDeckId,
      })
      .from(rooms)
      .where(roomIdentifierCondition(identifier))
      .limit(1);
    return rows[0] ?? null;
  }

  /**
   * 6 桁コードを採番して部屋を作る。
   * コードは一意制約に当たったら生成し直す（最大 MAX_CODE_ATTEMPTS 回）。
   */
  async createRoom(ownerPlayerId: string, selectedDeckId: string) {
    for (let attempt = 1; attempt <= MAX_CODE_ATTEMPTS; attempt += 1) {
      const code = generateRoomCode();
      try {
        const created = await this.db
          .insert(rooms)
          .values({ ownerPlayerId, status: "waiting", selectedDeckId, code })
          .returning({
            id: rooms.id,
            publicId: rooms.publicId,
            code: rooms.code,
            selectedDeckId: rooms.selectedDeckId,
          });
        return created[0] ?? null;
      } catch (error) {
        const isDuplicateCode = (error as { code?: string } | null)?.code === "23505";
        if (isDuplicateCode && attempt < MAX_CODE_ATTEMPTS) continue;
        throw error;
      }
    }
    throw new Response("Failed to allocate a room code", { status: 503 });
  }

  async setStatus(roomId: number, status: "waiting" | "in_game" | "finished") {
    await this.db.update(rooms).set({ status }).where(eq(rooms.id, roomId));
  }

  async setSelectedDeckId(roomId: number, selectedDeckId: string) {
    await this.db.update(rooms).set({ selectedDeckId }).where(eq(rooms.id, roomId));
  }

  async deleteRoomById(roomId: number) {
    await this.db.delete(rooms).where(eq(rooms.id, roomId));
  }

  async listRoomPlayers(roomId: number) {
    return this.db
      .select({
        playerId: roomPlayers.playerId,
        isOwner: roomPlayers.isOwner,
        joinedAt: roomPlayers.joinedAt,
      })
      .from(roomPlayers)
      .where(eq(roomPlayers.roomId, roomId))
      .orderBy(asc(roomPlayers.joinedAt));
  }

  async countPlayersByRoomIds(roomIds: number[]) {
    if (roomIds.length === 0) return new Map<number, number>();
    const rows = await this.db
      .select({ roomId: roomPlayers.roomId })
      .from(roomPlayers)
      .where(inArray(roomPlayers.roomId, roomIds));
    const map = new Map<number, number>();
    for (const r of rows) map.set(r.roomId, (map.get(r.roomId) ?? 0) + 1);
    return map;
  }

  async joinRoom(roomId: number, playerId: string, isOwner: boolean) {
    await this.db.insert(roomPlayers).values({ roomId, playerId, isOwner }).onConflictDoNothing();
  }

  async leaveRoom(roomId: number, playerId: string) {
    await this.db
      .delete(roomPlayers)
      .where(and(eq(roomPlayers.roomId, roomId), eq(roomPlayers.playerId, playerId)));
  }

  async isRoomOwner(roomId: number, playerId: string) {
    const rows = await this.db
      .select({ isOwner: roomPlayers.isOwner })
      .from(roomPlayers)
      .where(and(eq(roomPlayers.roomId, roomId), eq(roomPlayers.playerId, playerId)))
      .limit(1);
    return rows[0]?.isOwner ?? false;
  }

  async hasAnyPlayers(roomId: number) {
    const rows = await this.db
      .select({ playerId: roomPlayers.playerId })
      .from(roomPlayers)
      .where(eq(roomPlayers.roomId, roomId))
      .limit(1);
    return rows.length > 0;
  }
}
