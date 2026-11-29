import { players, roomPlayers, rooms } from "@packages/db/schemas";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { generateRoomCode } from "../roomCode";
import { roomIdentifierCondition } from "../roomLookup";
import type { DrizzleDB } from "../types";

/** 1 ルームの定員。Figma の 5 人対戦に合わせる。 */
export const MAX_ROOM_PLAYERS = 5;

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
   * 6 桁コードを採番して部屋を作り、作成者を同時に参加させる（1 ステートメント）。
   * コードは一意制約に当たったら生成し直す（最大 MAX_CODE_ATTEMPTS 回）。
   * 部屋と参加は同じステートメントなので、片方だけ残ることはない。
   */
  async createRoomWithOwner(ownerPlayerId: string, selectedDeckId: string) {
    for (let attempt = 1; attempt <= MAX_CODE_ATTEMPTS; attempt += 1) {
      const code = generateRoomCode();
      try {
        const rows = await this.db.execute(sql`
          WITH r AS (
            INSERT INTO rooms (owner_player_id, status, selected_deck_id, code)
            VALUES (${ownerPlayerId}::uuid, 'waiting', ${selectedDeckId}::uuid, ${code}::text)
            RETURNING id, public_id, code, selected_deck_id
          ),
          rp AS (
            INSERT INTO room_players (room_id, player_id, is_owner)
            SELECT r.id, ${ownerPlayerId}::uuid, true FROM r
            RETURNING 1
          )
          SELECT id,
                 public_id AS "publicId",
                 code,
                 selected_deck_id AS "selectedDeckId"
          FROM r
        `);
        const created = (
          rows as unknown as Array<{
            id: number;
            publicId: string;
            code: string;
            selectedDeckId: string | null;
          }>
        )[0];
        return created ?? null;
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
        displayName: players.displayName,
        // ルーム画面の「勝利 N」バッジ用（通算勝利数）。
        wins: players.wins,
      })
      .from(roomPlayers)
      .innerJoin(players, eq(players.id, roomPlayers.playerId))
      .where(eq(roomPlayers.roomId, roomId))
      .orderBy(asc(roomPlayers.joinedAt));
  }

  /** 部屋の参加人数。定員チェックに使う。 */
  async countRoomPlayers(roomId: number) {
    const rows = await this.db
      .select({ playerId: roomPlayers.playerId })
      .from(roomPlayers)
      .where(eq(roomPlayers.roomId, roomId));
    return rows.length;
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

  /**
   * 参加を 1 ステートメントで行う。
   *
   * - 既に参加済み → 何も変えずに成功（従来どおり素通し）
   * - 定員（MAX_ROOM_PLAYERS）超過 → 400
   * - 部屋が無い → 404
   *
   * 「存在確認 → 人数カウント → INSERT」の 3 往復を、参加条件を WHERE に埋めた
   * INSERT ... SELECT 1 本にまとめた。影響行数 0 のときだけ理由を追加クエリで切り分ける。
   */
  async joinRoom(roomId: number, playerId: string, isOwner: boolean) {
    const rows = await this.db.execute(sql`
      INSERT INTO room_players (room_id, player_id, is_owner)
      SELECT r.id, ${playerId}::uuid, ${isOwner}::boolean
      FROM rooms r
      WHERE r.id = ${roomId}::int
        AND (
          EXISTS (
            SELECT 1 FROM room_players rp
            WHERE rp.room_id = r.id AND rp.player_id = ${playerId}::uuid
          )
          OR (SELECT count(*) FROM room_players rp2 WHERE rp2.room_id = r.id) < ${MAX_ROOM_PLAYERS}::int
        )
      ON CONFLICT (room_id, player_id) DO UPDATE SET is_owner = room_players.is_owner
      RETURNING player_id
    `);
    if ((rows as unknown as unknown[]).length > 0) return;

    // ここから下は失敗経路のみ（追加の往復は 2 回まで）。
    const exists = await this.db
      .select({ id: rooms.id })
      .from(rooms)
      .where(eq(rooms.id, roomId))
      .limit(1);
    if (!exists[0]) throw new Response("Room not found", { status: 404 });
    const count = await this.countRoomPlayers(roomId);
    if (count >= MAX_ROOM_PLAYERS) {
      throw new Response(`このルームは満員です（上限 ${MAX_ROOM_PLAYERS} 人）`, { status: 400 });
    }
    throw new Response("Failed to join room", { status: 500 });
  }

  /**
   * 参加行を削除し、削除した行がオーナーだったかを返す。
   * 退出処理は「削除 → 残り人数 → オーナー移譲」の順で同じトランザクション内で行う。
   */
  async removePlayer(roomId: number, playerId: string) {
    const rows = await this.db
      .delete(roomPlayers)
      .where(and(eq(roomPlayers.roomId, roomId), eq(roomPlayers.playerId, playerId)))
      .returning({ isOwner: roomPlayers.isOwner });
    return rows[0]?.isOwner ?? false;
  }

  /**
   * オーナーを移譲する。`rooms.owner_player_id` と `room_players.is_owner` を必ず同時に更新し、
   * 1 部屋にオーナーが 2 人（または 0 人）にならないようにする。
   */
  async assignOwner(roomId: number, playerId: string) {
    await this.db.execute(sql`
      UPDATE rooms SET owner_player_id = ${playerId}::uuid WHERE id = ${roomId}::int
    `);
    await this.db.execute(sql`
      UPDATE room_players
      SET is_owner = (player_id = ${playerId}::uuid)
      WHERE room_id = ${roomId}::int
        AND is_owner IS DISTINCT FROM (player_id = ${playerId}::uuid)
    `);
  }

  /**
   * 残骸ルームを掃除する（ロビー読み込み時に 1 ステートメントで実行）。
   *
   * - 参加者 0 人（waiting / in_game / finished を問わない）
   * - 作成から 24 時間を超えた部屋（状態を問わない。放置された対戦もここで消える）
   *
   * 部屋を消すと games / game_events / room_players は FK の CASCADE で一緒に消える。
   */
  async purgeStaleRooms() {
    const rows = await this.db.execute(sql`
      DELETE FROM rooms r
      WHERE r.created_at < now() - interval '24 hours'
         OR NOT EXISTS (SELECT 1 FROM room_players rp WHERE rp.room_id = r.id)
      RETURNING r.id
    `);
    return (rows as unknown as unknown[]).length;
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
