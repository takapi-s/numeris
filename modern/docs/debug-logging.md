# デバッグ用の行動ログ（Phase 1 設計）

目的: 「なぜ勝った／勝たなかったか」「どの操作がどの順で起きたか」を後から追えるようにする。
2026-12-01 の不具合2件（copy で呪いが発動しない／プレゼントで勝敗が付かない）は、
判定理由が残っていないためコードを読むしかなかった。

## 1. 保存先

既存テーブルを使う（新規テーブルは作らない）: `game_events`

| 列 | 内容 |
|---|---|
| `room_id` / `game_id` | 対象の部屋・試合 |
| `type` | イベント種別（下記） |
| `payload` (jsonb) | 下記の共通スキーマ |
| `created_at` | サーバ時刻 |

インデックスは既存の3本（room / game / created_at）を使う。

## 2. イベント種別（今回追加する値）

既存: `room_created` `player_joined` `player_left` `game_started` `card_played` `card_drawn` `turn_passed` `game_finished`

追加（`0006_game_event_logging.sql`）:

| type | いつ |
|---|---|
| `ability_triggered` | アビリティの効果が解決した（copy が複製しなかった場合も含む） |
| `target_selected` | 対象選択（カード・相手）が確定した |
| `card_given` | カードを渡した（giveCard） |
| `card_discarded` | カードを捨てた（discard 系） |
| `win_checked` | 勝敗判定を実行し、**勝ちになった** |
| `win_declined` | 勝敗判定を実行し、**条件を満たさず勝ちにしなかった** |

`win_declined` が今回の要。`reason` に `hand_empty_without_play` / `still_playing` /
`simultaneous` などが入る（`game/domain/winDecision.ts`）。

## 3. payload の共通スキーマ

```json
{
  "seq": 12,
  "type": "card_played",
  "actorPlayerId": "p_abc",
  "targetPlayerId": "p_def",
  "targetCardId": "c_123",
  "cardId": "c_456",
  "turnNumber": 7,
  "handCountBefore": 3,
  "handCountAfter": 2,
  "discardTop": "c_456",
  "deckCount": 18,
  "actionId": "act_1759...",
  "reason": "played_last_card"
}
```

- `seq` は **1 試合内の連番**（並び替えの唯一の根拠。`created_at` は同一秒で並ぶため使わない）
- `actionId` はクライアントが生成（Phase 2）。同じ値でサーバ側イベントと突合する
- `reason` は勝敗イベントで必須。それ以外は null 可
- **禁止キー**: `email` `password` `token` `cookie` `secret` `ip`
  （`assertNoForbiddenKeys()` でテスト時に検査）

## 4. 保持（**削除しない**）

**ログは永久保持する。期間・行数による自動削除もしない**（2026-12-03 の決定）。
`game_events` / `ui_events` の親（rooms / games）を消しても `ON DELETE SET NULL` で
ログは残る（`0008_logs_survive_parent_delete.sql`）。

| 項目 | 値 |
|---|---|
| 保持 | **永久（削除しない）** |
| 親の削除時 | `room_id` / `game_id` が NULL になるだけで行は残る |
| 1 試合あたり | 目安 200 行以内（1 手番 1〜3 行） |
| payload | 1 行 **2KB 以下**を目安。カード配列は入れず ID のみ |
| 増加の監視 | 行数・サイズを定期的に確認し、**必要ならエクスポートして保管**（削除はしない） |

削除処理は持たない。部屋・ゲームを消してもログは残るため、残骸掃除の対象にもならない。

## 5. エクスポート

```bash
DATABASE_URL=postgresql://... node modern/scripts/export-game-log.mjs --game 123 > game-123.jsonl
DATABASE_URL=postgresql://... node modern/scripts/export-game-log.mjs --room R6NHRC --out /tmp/r.jsonl
```

接続文字列は**環境変数のみ**（引数・ログ・エラーメッセージに出さない）。

## 6. Phase 2（クライアントのボタンログ）

- 画面ID・操作ID・対象・`action_id`・時刻を POST で送る（`/api/log`）
- **サーバ側イベントと同じ `actionId`** を必ず含め、`game_events` に `type: "ui_action"` で保存
- 個人情報は送らない（playerId と操作名のみ）

## 7. 未実施（承認後）

- `0006_game_event_logging.sql` の**本番適用**（enum への値追加のみ）
- `GameService` から実際にイベントを書き込む配線
- Phase 2 のエンドポイント
