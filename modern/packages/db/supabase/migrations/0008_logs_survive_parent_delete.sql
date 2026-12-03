-- 2026-12-03: ログは絶対に削除しない方針へ。
--
-- これまで game_events / ui_events は room_id / game_id が ON DELETE CASCADE で、
-- 部屋や試合を消すとログも消えていた（検証用の部屋を3件消したら game_events が
-- 20 行 → 15 行になった実例あり）。方針変更に伴い、親が消えてもログを残す。
--
-- 順序: game_events.room_id は NOT NULL なので、先に DROP NOT NULL してから
--       制約を付け替える（逆順だと SET NULL が成立しない）。
-- 制約名は本番DBから取得した実際の値。

-- 1) game_events.room_id を NULL 可にする
ALTER TABLE "public"."game_events" ALTER COLUMN "room_id" DROP NOT NULL;

-- 2) game_events の FK を SET NULL に付け替える
ALTER TABLE "public"."game_events" DROP CONSTRAINT "game_events_room_id_rooms_id_fk";
ALTER TABLE "public"."game_events" ADD CONSTRAINT "game_events_room_id_rooms_id_fk"
  FOREIGN KEY ("room_id") REFERENCES "public"."rooms"("id") ON DELETE SET NULL;

ALTER TABLE "public"."game_events" DROP CONSTRAINT "game_events_game_id_games_id_fk";
ALTER TABLE "public"."game_events" ADD CONSTRAINT "game_events_game_id_games_id_fk"
  FOREIGN KEY ("game_id") REFERENCES "public"."games"("id") ON DELETE SET NULL;

-- 3) ui_events の FK を SET NULL に付け替える（room_id / game_id は元から NULL 可）
ALTER TABLE "public"."ui_events" DROP CONSTRAINT "ui_events_room_id_fkey";
ALTER TABLE "public"."ui_events" ADD CONSTRAINT "ui_events_room_id_fkey"
  FOREIGN KEY ("room_id") REFERENCES "public"."rooms"("id") ON DELETE SET NULL;

ALTER TABLE "public"."ui_events" DROP CONSTRAINT "ui_events_game_id_fkey";
ALTER TABLE "public"."ui_events" ADD CONSTRAINT "ui_events_game_id_fkey"
  FOREIGN KEY ("game_id") REFERENCES "public"."games"("id") ON DELETE SET NULL;

-- 4) player_id は既に ON DELETE SET NULL（変更なし）
