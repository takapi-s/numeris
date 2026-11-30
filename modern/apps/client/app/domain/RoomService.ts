import { redirect } from "react-router";
import { RoomRepository } from "./repositories/RoomRepository";

export class RoomService {
  constructor(private readonly rooms: RoomRepository) {}

  async createRoom(ownerPlayerId: string, selectedDeckId: string) {
    // 部屋の作成と作成者の参加は 1 ステートメント（往復 1 回）で行う。
    const created = await this.rooms.createRoomWithOwner(ownerPlayerId, selectedDeckId);
    if (!created) throw new Response("Failed to create room", { status: 500 });
    return created;
  }

  async joinRoomByPublicId(roomPublicId: string, playerId: string) {
    const room = await this.rooms.getRoomByIdentifier(roomPublicId);
    if (!room) throw new Response("Room not found", { status: 404 });
    // 進行中の途中参加は拒否する。turnOrder と hands が食い違う状態を作らない
    // （既存メンバーの再入室・リロードは通す）。
    if (room.status === "in_game") {
      const seats = await this.rooms.listRoomPlayers(room.id);
      if (!seats.some((seat) => seat.playerId === playerId)) {
        throw new Response("このルームは対戦中です", { status: 400 });
      }
    }
    await this.rooms.joinRoom(room.id, playerId, room.ownerPlayerId === playerId);
    return room;
  }

  /**
   * 待機中の退出。同じトランザクションで次の 3 つを行う。
   *
   * 1. 参加行を削除
   * 2. 0 人になったら部屋を削除（games / game_events / room_players は CASCADE）
   * 3. ホストが抜けたら、参加順（joined_at 昇順）の先頭へオーナーを移譲
   *
   * 退出者の画面はロビーへ戻す（`redirect` を throw する）。
   */
  async leaveRoomByPublicId(roomPublicId: string, playerId: string) {
    await this.rooms.transaction(async (tx) => {
      const roomRepo = new RoomRepository(tx);
      const room = await roomRepo.getRoomByIdentifier(roomPublicId);
      if (!room) return;

      const wasSeatOwner = await roomRepo.removePlayer(room.id, playerId);
      const remaining = await roomRepo.listRoomPlayers(room.id);

      if (remaining.length === 0) {
        await roomRepo.deleteRoomById(room.id);
        return;
      }

      // 席の is_owner が壊れていても、rooms.owner_player_id が退出者なら移譲する。
      if (wasSeatOwner || room.ownerPlayerId === playerId) {
        const next = remaining[0];
        if (next) await roomRepo.assignOwner(room.id, next.playerId);
      }
    });

    throw redirect("/");
  }
}
