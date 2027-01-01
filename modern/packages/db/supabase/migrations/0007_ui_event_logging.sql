-- 2026-12-03: ユーザーのボタン操作ログ（Phase 2）。適用は承認後。
--
-- 型の根拠（本番 information_schema の実測）:
--   rooms.id  = integer   games.id = integer   room_players.player_id = uuid
--   players.id = uuid     ← 当初 integer で宣言して 42804 で失敗した
-- よって room_id / game_id は integer、player_id は uuid にする。
CREATE TABLE IF NOT EXISTS "public"."ui_events" (
  "id" integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "room_id" integer REFERENCES "public"."rooms"("id") ON DELETE CASCADE,
  "game_id" integer REFERENCES "public"."games"("id") ON DELETE CASCADE,
  "player_id" uuid REFERENCES "public"."players"("id") ON DELETE SET NULL,
  "session_id" text,
  "screen" text NOT NULL,
  "control_id" text NOT NULL,
  "action_id" text,
  "payload" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "created_at" timestamp with time zone NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "ui_events_game_id_idx" ON "public"."ui_events" ("game_id");
CREATE INDEX IF NOT EXISTS "ui_events_created_at_idx" ON "public"."ui_events" ("created_at");
CREATE INDEX IF NOT EXISTS "ui_events_action_id_idx" ON "public"."ui_events" ("action_id");
