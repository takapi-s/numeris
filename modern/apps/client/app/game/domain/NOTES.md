# legacy と modern のゲームルール差分

対象: `modern/apps/client/app/game/domain/`
参照元: `legacy/src/hooks/useGameLogic.ts`（Firebase 版・参照専用）

legacy を正とし、modern 側で意図的に変えた点だけをここに残す。
行番号は 2026-11-27 時点の `legacy/src/hooks/useGameLogic.ts` に対応する。

## 状態語彙の対応

| legacy (`rooms/{id}/gameState`) | modern (`GameState.status`) | 採否 |
|---|---|---|
| 未設定（対戦中） | `"playing"` | そのまま継承 |
| `"win"` | `"finished"` | 名称のみ変更。意味は同じ（勝者確定） |
| `"draw"` | `"draw"` | そのまま継承（山札・捨て札が両方空） |
| `"disconnect"` | **未実装** | modern には切断検知（Supabase Presence / onDisconnect 相当）が無いため語彙を持たない |

`winnerPlayerId` は legacy の `rooms/{id}/winner` に対応する。`draw` のときは明示的に `null`。

## 勝敗判定

| 項目 | legacy の挙動 | modern の挙動 | 採否と理由 |
|---|---|---|---|
| 走査範囲 | `route`（ターン順）全員の手札を走査し、最初に 0 枚になったプレイヤーを勝者（`useGameLogic.ts:419-428`） | `turnOrder` 全員を走査し最初の 0 枚を勝者（`Game.findWinner`） | **legacy 準拠**。以前はプレイした本人のみを見ており、他プレイヤーが 0 枚でも終わらなかった（退行） |
| 評価タイミング | カードプレイ後、アビリティ発動 → Firebase から最新スナップショット再取得 → 走査。勝者不在なら `passTurn()` | カードプレイ後、`applyOnPlay` → `findWinner` → 勝者不在なら `endTurn()` | legacy と同じ順序。差分は「スナップショット再取得」が無い点のみ（modern は単一 state を直接更新するため不要） |
| ドロー時の判定 | 判定しない | 判定しない | legacy 準拠 |
| 勝者確定後 | `gameState="win"` にして終了。手番は進めない | `status="finished"`、`winnerPlayerId` 設定、`endTurn()` を呼ばず return | legacy 準拠。`turnNumber` も増やさない |

## 山札切れ

| 項目 | legacy の挙動 | modern の挙動 | 採否と理由 |
|---|---|---|---|
| 山札が空・捨て札あり | `shuffle([...discardPile])` を新しい山札にし、`discardPile` を空にしてから 1 枚引く（`useGameLogic.ts:456-472`） | `reshuffleDiscardIntoDeck()` で同じ処理を行い、そのままドローを続行 | **legacy 準拠**。以前は山札が尽きた時点で即 `draw` にして試合が途中終了していた（退行） |
| 上カード（捨て札先頭）の扱い | 捨て札を**丸ごと**再シャッフルする。上カードも含まれ、`discardPile` は空になる | 同じく丸ごと再シャッフルし、`discardPile` を空にする | legacy 準拠。上カードを残す案は採らない（legacy に無い挙動を足さない） |
| 山札も捨て札も空 | `gameState="draw"` にして終了 | `status="draw"`、`winnerPlayerId=null` にして終了 | legacy 準拠 |
| 引く位置 | `pop()`（末尾から） | `shift()`（先頭から） | **意図的に相違**。山札は事前にシャッフル済みで位置に意味がないため、modern 既存コードの `shift()` を維持した。挙動の差は出ない |
| 部分ドロー（要求枚数 > 残枚数） | ループ内で毎回補充し、補充できなければ `draw` | 同じく毎回 `reshuffleDiscardIntoDeck()` を試す | legacy 準拠（legacy は 1 枚ずつしか引かないため明示的な等価実装） |

## その他の差分

| 項目 | legacy | modern | 採否 |
|---|---|---|---|
| 再接続・切断 | `onDisconnect` で `disconnect` 状態にし、ルームへ戻す | 未実装（明示的な「退出」のみ） | 未着手（Supabase Presence 実装時に再検討）。タブを閉じただけでは退出にならない |
| 明示的な退出（退出ボタン） | 退出ボタンは無い。`onDisconnect` で `rooms/{id}/players/{pid}` を消し、`gameState="disconnect"` にする | `intent=leave_room` で退出。2人（残り1人）= 不戦勝で `finished`、3人以上 = 退出者を手番から外し手札を捨て札へ戻して続行。`game_events` に `player_left` / `game_finished`（`reason: "player_left"`）を記録 | **modern で追加**。ルール（勝者判定・再シャッフル・手番順）には影響しない。退出の順序で手番を飛ばす点だけ人数別の決めごとを持つ |
| ターン制限時間 | `setTimer(20)` のカウントダウン | 未実装 | 未着手 |
| 永続化 | Firebase Realtime Database | Postgres (`games.state` に JSONB) | アーキテクチャ差異。ルールには影響しない |
| 終了の通知 | `rooms/{id}/gameState="win"` と `rooms/{id}/winner` のみ（イベントログは無い） | 上記に加えて `rooms.status="waiting"`（終了後は待機へ戻す）と `game_events` の `game_finished`（payload: `{ status, winnerPlayerId, drawReason, reason }`）を記録 | **modern で追加**。`rooms` に `waiting`/`in_game`/`finished` の列挙があり、終了をイベント欄に残す必要があるため。終了後は `finished` のままにせず待機へ戻し、同じメンバーで再戦できるようにした（下の表）。ルール（勝者判定・再シャッフル・手番順）には影響しない |
| 終了後の intent | `gameState` が `win`/`draw` になると画面側が離脱する。Firebase 側に拒否ロジックは無い | ドメインは no-op、`GameService.applyIntent` は status が `playing` 以外なら書き込みをせず即 return | **modern で追加**。no-op のままイベントだけ記録すると `card_played` 等の幻イベントが残るため |

## 試合後・通算成績（modern で追加）

| 項目 | legacy の挙動 | modern の挙動 | 採否と理由 |
|---|---|---|---|
| 試合終了後の部屋 | `gameState` を `win`/`draw` にして終わり。再戦の導線は無い | `rooms.status` を `waiting` へ戻し、メンバーを残したまま同じ部屋で再戦できる。勝敗画面の主ボタンは「ルームに戻る」で `/rooms/<code>` へ | **modern で追加**。同じメンバーで続けて遊べなかったため |
| 再戦のゲーム | 1 部屋 1 ゲーム（同じ場所を上書き） | 再戦では新しい `games` 行を作り、前の試合は履歴として残す（1 部屋 1 試合の一意制約 `games_room_id_uidx` を 0005 で削除） | **modern で追加**。結果とイベント履歴を消さないため。画面は最新の `games` 行だけを読む |
| 通算成績 | 無し | `players.wins` / `players.games_played`。`playing` → `finished`/`draw` に遷移した瞬間に 1 回だけ加算（`game_finished` の一意インデックスと同じトランザクション） | **modern で追加**。勝者判定・手番・山札の挙動には影響しない |
| パスの通知 | 無し（パスは手番送りだけ） | `state.lastPassed`（`playerId` / `displayName` / `turnNumber`）を状態に持たせ、自分は「パスしました」2 秒、他の人には「〈名前〉さんがパスしました」5 秒。手番が変わったら手番バナーを 1 回だけ強調 | **modern で追加**。押しても何が起きたか分からなかったため。`turnNumber` を識別子にして、同じ人が続けてパスしても通知を出し直す |

## 未対応として残している点

- `disconnect` 相当（切断検知）。**画面を閉じただけでは退出にならず、参加行と部屋が残る**（「退出」ボタンで抜ける運用）
- ターン制限時間とタイムアウト時の自動パス
- 山札再シャッフル時に「捨て札の上カードを残す」UNO 公式寄りの挙動（legacy が採用していないため入れていない）
