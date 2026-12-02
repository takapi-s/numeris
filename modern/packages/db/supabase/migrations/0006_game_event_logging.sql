-- 2026-12-01: デバッグ用の行動ログ（Phase 1）。
-- 既存の game_event_type enum に値を追加する。値の削除はできないため追加のみ。
ALTER TYPE "public"."game_event_type" ADD VALUE IF NOT EXISTS 'ability_triggered';
ALTER TYPE "public"."game_event_type" ADD VALUE IF NOT EXISTS 'target_selected';
ALTER TYPE "public"."game_event_type" ADD VALUE IF NOT EXISTS 'card_given';
ALTER TYPE "public"."game_event_type" ADD VALUE IF NOT EXISTS 'card_discarded';
ALTER TYPE "public"."game_event_type" ADD VALUE IF NOT EXISTS 'win_checked';
ALTER TYPE "public"."game_event_type" ADD VALUE IF NOT EXISTS 'win_declined';
