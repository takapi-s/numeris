import { index, integer, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

import { games } from "./games";
import { players } from "./players";
import { rooms } from "./rooms";

/**
 * ユーザーのボタン操作ログ（Phase 2）。
 * `game_events`（ゲームの進行）とは分ける。200行/試合の上限に食い込ませないため。
 */
export const uiEvents = pgTable(
  "ui_events",
  {
    id: integer("id").generatedAlwaysAsIdentity().primaryKey(),
    // ログは消さない方針: 親が消えても行を残す（0008 で SET NULL に変更）。
    roomId: integer("room_id").references(() => rooms.id, { onDelete: "set null" }),
    gameId: integer("game_id").references(() => games.id, { onDelete: "set null" }),
    // players.id は uuid（rooms / games は integer）。room_players.player_id と同じ型に揃える。
    playerId: uuid("player_id").references(() => players.id, { onDelete: "set null" }),
    /** 端末ごとの識別子（Cookie とは別。個人情報を含めないランダム値）。 */
    sessionId: text("session_id"),
    /** 画面: lobby / room / game。 */
    screen: text("screen").notNull(),
    /** 操作ID: play-card / draw / pass / select-card / select-target / leave / rules など。 */
    controlId: text("control_id").notNull(),
    /** サーバーの intent と同じ値。game_events と突合する。 */
    actionId: text("action_id"),
    payload: jsonb("payload").notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    gameIdIdx: index("ui_events_game_id_idx").on(table.gameId),
    createdAtIdx: index("ui_events_created_at_idx").on(table.createdAt),
    actionIdIdx: index("ui_events_action_id_idx").on(table.actionId),
  }),
);
