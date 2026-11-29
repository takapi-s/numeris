-- 勝利数・対戦数の記録と、再戦のためのゲーム履歴化
--
-- 1) players.wins / players.games_played を足す。
--    既存行は default 0 でバックフィルされる（not null default）。
-- 2) 集計の冪等性を DB 側でも保証する。同じゲームの game_finished は 1 行だけ。
-- 3) 1 部屋 1 試合の一意制約を外す。再戦では新しい games 行を作り、前の試合は履歴として残す。
--    （既存データは一意制約のため重複しないので drop しても安全）

alter table "public"."players" add column if not exists "wins" integer not null default 0;
alter table "public"."players" add column if not exists "games_played" integer not null default 0;

create index if not exists "players_wins_idx" on "public"."players" ("wins" desc);

create unique index if not exists "game_events_game_finished_uidx"
  on "public"."game_events" ("game_id")
  where "type" = 'game_finished';

drop index if exists "public"."games_room_id_uidx";
