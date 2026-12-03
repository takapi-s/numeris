import { index, integer, jsonb, pgEnum, pgTable, timestamp } from "drizzle-orm/pg-core";

import { games } from "./games";
import { rooms } from "./rooms";

export const GAME_EVENT_TYPE_VALUES = [
  "room_created",
  "player_joined",
  "player_left",
  "game_started",
  "card_played",
  "card_drawn",
  "turn_passed",
  "game_finished",
  "ability_triggered",
  "target_selected",
  "card_given",
  "card_discarded",
  "win_checked",
  "win_declined",
] as const;
export type GameEventType = (typeof GAME_EVENT_TYPE_VALUES)[number];
export const gameEventTypeEnum = pgEnum("game_event_type", GAME_EVENT_TYPE_VALUES);

export const gameEvents = pgTable(
  "game_events",
  {
    id: integer("id").generatedAlwaysAsIdentity().primaryKey(),
    // ログは消さない方針: 親が消えても行を残すため SET NULL（0008）。
    roomId: integer("room_id").references(() => rooms.id, { onDelete: "set null", onUpdate: "cascade" }),
    gameId: integer("game_id").references(() => games.id, { onDelete: "set null", onUpdate: "cascade" }),
    type: gameEventTypeEnum("type").notNull(),
    payload: jsonb("payload").notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    roomIdIdx: index("game_events_room_id_idx").on(table.roomId),
    gameIdIdx: index("game_events_game_id_idx").on(table.gameId),
    createdAtIdx: index("game_events_created_at_idx").on(table.createdAt),
  }),
);

