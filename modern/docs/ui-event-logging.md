# ボタン操作ログ（Phase 2 設計）

目的: 「押したのに何も起きなかった」を後から特定する。
`ui_events`（押した）と `game_events`（起きた）を `action_id` で突合する。

## 1. テーブル

`ui_events`（`0007_ui_event_logging.sql`・**未適用**）

| 列 | 型 | 用途 |
|---|---|---|
| `id` | identity | PK |
| `room_id` | int (FK rooms, CASCADE) | 部屋 |
| `game_id` | int (FK games, CASCADE, nullable) | 試合前の操作は NULL |
| `player_id` | int (FK players, SET NULL) | 操作者 |
| `session_id` | text | 端末識別（ランダム値。個人情報を含めない） |
| `screen` | text | `lobby` / `room` / `game` |
| `control_id` | text | 操作ID（下記） |
| `action_id` | text | サーバーの intent と同じ値。突合キー |
| `payload` | jsonb | 対象・カード・理由など |
| `created_at` | timestamptz | サーバ受信時刻 |

インデックス: `game_id` / `created_at` / `action_id`。

## 2. 記録する操作（control_id 一覧）

| control_id | 画面 | 内容 |
|---|---|---|
| `create-room` | lobby | 部屋を作る |
| `join-by-code` | lobby | 6桁コードで参加 |
| `open-room` | lobby | 一覧から部屋へ |
| `start-game` | room | 対戦開始 |
| `leave-room` | room / game | 退出 |
| `toggle-bgm` | 全画面 | BGM オン/オフ |
| `open-rules` / `close-rules` | room / game | ルールパネル |
| `draw` | game | 山札から引く |
| `pass` | game | パス（無効理由も payload に残す） |
| `select-card` | game | 手札の選択 |
| `select-target-card` | game | 対象カードの選択 |
| `select-target-player` | game | 対象相手の選択 |
| `play-card` | game | カードを出す（ドラッグ / ダブルクリック / Enter も同じ） |
| `cancel-selection` | game | Escape / キャンセル |

**除外**: スクロール・ホバー・ツールチップ表示（量が多く解析価値が低い）。
文字入力の途中経過（ニックネーム欄は送信時のみ `player-setup` として記録）。

### 2.1 payload の決めごと（段階2〜4）

| control_id | screen | payload | game_id |
|---|---|---|---|
| `toggle-bgm` | lobby / room / game | `{ enabled: true \| false }` — **押した後**どちらへ倒したか | `null` |
| `open-rules` / `close-rules` | game | なし | `null` |
| `leave-room` | room | `{ phase: "waiting" }` | `null` |
| `leave-room` | game | `{ phase: "in_game" \| "waiting" }`（`playing` のときだけ `in_game`） | その試合 |
| `create-room` | lobby | なし | `null` |
| `join-by-code` | lobby | `{ ok: true }` / `{ ok: false, reason: "..." }` | `null` |
| `open-room` | lobby | `{ code: "XXXXXX" }` | `null` |
| `start-game` | room | `{ playerCount: N }` | `null` |

- **`join-by-code` はサーバー側で記録する。** 成功すると次の画面へ redirect するため、
  クライアントは成否を観測できない。失敗理由（コード不一致・満員など）は
  実ユーザーが最初に詰まる場所なので、`reason` に日本語文言をそのまま残す。
  `action_id` はサーバーが発行する（突合先の `game_events` が無い操作なので問題ない）。
- **BGM は「どちらへ倒したか」を残す。** 現在値だけだと「音が出ない」ときに、
  自分でオフにしたのか最初から鳴っていないのかを区別できない。
- **退出は対戦中か待機中かを残す。** `in_game` の退出は不戦勝など状態が動くため、
  `game_events.player_left` / `game_finished` と同じ `action_id` を payload に載せる。


## 3. 送信（クライアント）

- 生成: `crypto.randomUUID()` で `action_id`（押下時に即生成し、`<Form>` の hidden にも入れる）
- バッファ: 最大 20 件。`fetch` は `keepalive: true` で送る
- **fire-and-forget**: 失敗しても操作は止めない。失敗件数は `window.__uiLogDropped` に加算（開発時のみ表示）
- 失敗時は 1 回だけ再送（500ms 後）。それ以上は捨ててカウント
- **書き込み直前に `assertNoForbiddenKeys()`**（サーバ側で実施）
- `screen` はルートから、`room_id` / `game_id` は loader から埋める

## 4. エンドポイント

`POST /api/ui-events`（同一 Worker、`ui_events` へ INSERT）

```json
{ "events": [ { "screen": "game", "controlId": "draw", "actionId": "…", "roomId": 12, "gameId": 34, "payload": { "handCountBefore": 7 } } ] }
```

- 上限: 1リクエスト 20 件、payload 合計 16KB。超過は 400
- 認証: セッション（`playerId`）があれば紐づける。無くても受け付ける（ログイン前の操作も拾う）
- 失敗しても 200 を返さない（クライアントは再送判断に使う）

## 5. 保持（**削除しない**）

**ログは永久保持する。期間・行数による自動削除も、手動削除もしない**（2026-12-03 の決定）。

| 項目 | 値 |
|---|---|
| 保持 | **永久（削除しない）** |
| 親の削除時 | `ON DELETE SET NULL` でログは残る（`0008`）。`room_id` / `game_id` が NULL の行は「親が消えたログ」 |
| 1操作 | payload 1KB 以下（目安） |
| 増加の監視 | 行数・サイズを定期的に確認し、**必要ならエクスポートして保管する**（削除はしない） |
| 検証データ | 部屋・プレイヤー・ゲームだけを消す。ログは `payload.e2e = true` / `session_id = 'e2e'` で除外して読む |

## 6. エクスポート（突合）

`scripts/export-game-log.mjs --game <id>` を拡張し、**`game_events` と `ui_events` を時刻順にマージ**した JSONL を出す。

```jsonl
{"source":"ui","at":"2026-12-03T02:51:00.123Z","controlId":"draw","actionId":"a1","payload":{...}}
{"source":"game","at":"2026-12-03T02:51:00.456Z","type":"card_drawn","seq":1,"actionId":"a1","payload":{...}}
```

同じ `actionId` が並ぶので、「押した（ui）→ 起きた（game）」を1ファイルで追える。
`ui_events` が未作成の環境では自動でスキップし、`game_events` のみ出す（後方互換）。

## 7. E2E と検証データ（2026-12-03 追加）

### 本番 DB を汚さない方針

- E2E の既定 `baseURL` は **`http://localhost:5173`（ローカル）**
- 本番らしき URL を指定した場合は**起動時に例外**で止まる。意図して実行するときだけ
  `E2E_ALLOW_PROD=1` を付ける
- E2E のブラウザは `x-e2e: 1` ヘッダを送る。サーバはこれを見て
  - `ui_events.session_id = "e2e"` / `payload.e2e = true`
  - `game_events.payload.e2e = true`
  を付ける（実ユーザーの行と機械的に区別できる）

### 掃除条件（id を覚えない）

**ログ（`game_events` / `ui_events`）は削除しない**（2026-12-03 の決定）。
掃除するのは部屋とプレイヤーだけで、ログは `session_id = 'e2e'` / `payload.e2e = true` の
印で後から除外して読む。

```sql
-- 1) e2e-% が owner の部屋 → 2) e2e-% のプレイヤー
delete from rooms r using players p where p.id = r.owner_player_id and p.display_name like 'e2e-%';
delete from players where display_name like 'e2e-%';
```

`node modern/e2e/cleanup.mjs` がこの順で実行し、最後に
`rooms / players / games / game_events / ui_events` の**実数**を出す。

### 突合の検証は「行数」ではなく `action_id`

E2E 自身の操作も `ui_events` に入る（正しい挙動）ため、件数で判定しない。
`node modern/e2e/verify-actionid.mjs --game <id>` が
`ui_events.action_id` と `game_events.payload->>'actionId'` を突合し、
matched / unmatched を出す。matched が 0 なら exit 1。

### ゲーム進行と無関係な操作

`open-rules` / `toggle-bgm` などは `game_id` が **null** で入る（試合に紐づかない）。
`ui_events.game_id` は nullable なので問題ない。`room_id` は入る。

## 8. 実装状況

| 項目 | 状態 |
|---|---|
| 設計（本文書） | ✅ |
| スキーマ `packages/db/schemas/ui_events.ts` | ✅ |
| マイグレーション `0007` | ✅ 作成済み（**本番の適用状況はこの文書では断定しない**。読み取りで確認する） |
| `POST /api/ui-events` | ✅ 実装済み（`app/routes/api.ui-events.tsx`） |
| クライアントのバッファ・送信 | ✅ 実装済み（`app/lib/uiLog.ts`・pagehide で flush） |
| 段階1（`select-card` / `select-target-card` / `select-target-player` / `cancel-selection`） | ✅ 配線済み |
| 段階2（`toggle-bgm` / `open-rules` / `close-rules`） | ✅ 配線済み |
| 段階3（`leave-room` + phase / action_id 突合） | ✅ 配線済み |
| 段階4（`create-room` / `join-by-code` / `open-room` / `start-game`） | ✅ 配線済み |
| E2E（`modern/e2e/tests/wiring.spec.ts`） | 🟡 spec 追加（ローカル DB が必要で**未実行**） |
| エクスポートのマージ | ✅ 実装済み（`--game` で ui_events があればマージ） |
