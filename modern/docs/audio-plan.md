# Numeris 音（BGM・効果音）実装計画

この文書は **実装前の設計図** です。コードは含みません（2026-11-30 時点、調査のみ）。
対象は `modern/`（React Router v7 SSR + Cloudflare Workers + ブラウザ）。

- 対象コード: `apps/client/app/game/`、`apps/client/app/routes/`、`apps/client/public/`
- 対象ブランチ: `feat/ability-draw-flights`（`main` へはマージしない）
- 表記ルール（`docs/game-rules.md` と同じ）
  - **実装**: コードを読んで確認した事実
  - **実測**: この環境でコマンドを実行して得た数値・応答
  - **未確認**: 確認できていない点
  - **推測**: コードや資料からこう解釈しているが断定できない点

---

## この文書の結論（先に読む）

**決めたこと**
1. 効果音は Web Audio API、BGM は `<audio loop>` を Web Audio のバスに合流。`AudioContext` は 1 つを共有（§2.1）。
2. スプライト化はしない。音 ID ごとの個別ファイル（§2.2）。
3. 音の判定は純粋関数 `deriveAudioCues(prev, next, viewerId)` に集約。再生は `AudioPort` の裏側（§7）。
4. MP3 96kbps モノラル単一形式。Opus は Phase 3 の最適化（§5.2）。
5. 初期値は SFX 0.6 / BGM 0（オフ）。設定は `localStorage: numeris.audio.v1`（§3.1）。
6. 素材は CC0 のみ。台帳は `docs/audio-credits.md`（§4）。
7. 22 種のアビリティ音は Phase 2 で固有音、Phase 1 は共通 1 音（§6）。

**決めていないこと**
- BGM の最終方式（`<audio>` か AudioBuffer か）＝ Phase 1 の iOS 実機で確定（§8.2 U1）
- 初期音量の最終値・効果音のトーン（デザイン確認。U2 / U3）
- シャッフル音の検出方法（サーバーに信号が無い。U5）
- 総容量の上限（Phase 3 で 3MB に上げるか。U6）

**Phase 1 の規模**: 音 8 本（BGM 1 + SFX 7）で **約 1.1MB**。

---

## 0. 現状（調査結果）

| 項目 | 結果 | 根拠 |
|---|---|---|
| 音関連のコード | **0 件**。`audio` / `sound` / `bgm` / `.mp3` / `.ogg` / `howler` を `apps/client` で検索して該当なし | 実測（grep） |
| 音声アセット | **0 件**。`public/` に音声ファイルなし。リポジトリ全体（`legacy/` 含む）でも 0 件 | 実測（find） |
| `public/` の中身 | `ability_icon/`（6.3MB）・`illust/`（696KB）・`card_graphic/`・`numbers/`・`deck.png`・`back-ground.png`・`favicon.ico`。合計 7.2MB | 実測（`du`） |
| 音声の既存実装 | なし。アニメーションの時間は `game/domain/animation.ts` の `ANIM` に集約済み（音の長さをこれに合わせる） | 実装 |
| テスト環境 | `vitest` の `environment: "node"`、対象は `app/**/*.test.ts(x)`。**DOM も Web Audio も無い** | 実測（`vitest.config.ts`） |
| E2E | Playwright は依存に無い（`package.json` に `playwright` なし） | 実測 |
| 素材生成の道具 | `ffmpeg` あり。`sox` / `opusenc` なし。GPU なし（AMD Phoenix1 内蔵、`nvidia-smi` なし）、メモリ 24GB | 実測 |
| 状態に載っている通知材料 | `lastPassed` / `lastLeft` / `finishReason` / `drawReason` / `hasDrawnThisTurn` / `turnNumber` / `stalledTurns` | 実装（`GameState.ts`） |
| サーバーのイベント語彙 | `room_created` `player_joined` `player_left` `game_started` `card_played` `card_drawn` `turn_passed` `game_finished`（8種） | 実装（`packages/db/schemas/game_events.ts`） |
| カウントダウン（制限時間） | **無い**。手番の制限時間も、残り時間表示も実装されていない | 実装 |
| 「あと1枚！」宣言 | **無い**（ゲーム仕様に存在しない）。手札 1 枚は観測できるが宣言操作は無い | 実装（`docs/game-rules.md`） |

**結論**: 音はゼロから入れる。既存の状態差分検出（`routes/game.$roomID/route.tsx` の `useEffect`）がそのまま音のトリガーに使える。

---

## 1. 必要な音の一覧（イベント → 音）

### 1.1 音 ID の決め方

`<分類>.<名前>` を音 ID にし、ファイル名とテスト・DOM 属性（`data-audio-cue`）で同じ語彙を使う。
ファイルは `public/sfx/<id>.mp3`、BGM は `public/bgm/<name>.mp3`、アビリティ固有音は `public/sfx/ability/<abilityName>.mp3`（`illust/` と同じ命名）。

### 1.2 BGM

| 音 ID | 画面・条件 | 長さ | ループ | 優先度 |
|---|---|---|---|---|
| `bgm.lobby` | `/`（ロビー・部屋一覧） | 60〜90s | する | 推奨 |
| `bgm.waiting` | `/rooms/:code`（`rooms.status = waiting`） | 30〜45s（`bgm.lobby` と共用可） | する | 推奨 |
| `bgm.battle` | `/game/:code`（`status = playing`） | 90〜120s | する | **必須** |
| `bgm.tension` | 自分の手札 1 枚 / デッドロック接近 | 20〜30s | する | あると良い（Phase 3） |

### 1.3 カード操作

| 音 ID | トリガー（実装の観測点） | 長さ | 優先度 | 備考 |
|---|---|---|---|---|
| `se.deal` | 開始配布。`ANIM.deal`（70ms 間隔）で1枚ずつ飛ぶ | 80〜120ms | **必須** | 連打になるので音量控えめ・間引き必須 |
| `se.draw` | 手札に id が増えた（`ANIM.draw` 200ms）。手動ドローと能力ドロー共通 | 140〜200ms | **必須** | 飛翔の着地に合わせる |
| `se.play` | `discardPile[0].id` が変わった／自分の出札の飛翔（`ANIM.play` 240ms） | 180〜240ms | **必須** | 着地で鳴らす（`onDone`） |
| `se.discard` | 捨て札の中身が入れ替わった（`ANIM.discardSwap` 180ms） | 150〜200ms | 推奨 | `se.play` と重ならない場面だけ |
| `se.shuffle` | 山札が空→捨て札を再シャッフルして補充 | 400〜600ms | あると良い | **現状サーバーにイベントが無い**（§8 U5） |

### 1.4 アビリティ発動（22 種）

方針: **Phase 1 は共通音 1 本、Phase 2 で 22 種すべて固有音**にする。
理由: 22 種を一括で用意すると素材調達とレビューが重い。一方で「今どの効果が起きたか」は音で一番伝わる情報なので、最終形は固有音にする。`illust/` が既に 22 種そろっているので、ファイル名の対応はそのまま流用できる。

| 音 ID | 対象 | 長さ | 優先度 |
|---|---|---|---|
| `se.ability` | Phase 1: 22 種すべて共通 | 250〜350ms | **必須**（Phase 1） |
| `se.ability.<name>` | `normal` `skip` `draw` `reverse` `drawTwoAll` `opponentDraw` `rainbow` `forceTrade` `swap` `extraTurn` `chain` `discard` `giveCard` `copy` `lightning` `reaper` `curse` `refresh` `Uno` `perfect` `prism` `rebuild` | 250〜600ms | **必須**（Phase 2） |

鳴らす条件: `card_played` の ability 名（クライアントは手札・捨て札の ability 名の差分で検出）。`normal` は無効果なので `se.play` のみでもよい（§8 U3 のデザイン判断）。

### 1.5 状態変化

| 音 ID | トリガー | 長さ | 優先度 | 備考 |
|---|---|---|---|---|
| `se.turn.mine` | `table.currentTurnPlayerId` が自分に変わった（`ANIM.turnFlash` 900ms と同時） | 400〜600ms | **必須** | 相手の手番は鳴らさない（うるさい） |
| `se.pass.mine` | `state.lastPassed.playerId === 自分` | 200〜250ms | 推奨 | 表示は 2 秒 |
| `se.pass.other` | `lastPassed.playerId !== 自分` | 200〜250ms | 推奨 | 表示は 5 秒 |
| `se.card.transform` | 手札カードの `abilityName` が変わった（`curse` / `prism`。`ANIM.flip` 320ms + `glow` 200ms） | 300〜400ms | **必須** | 「変化した」ことが音で分かる価値が高い |
| `se.field.change` | 場の色が変わった | — | 不要 | `se.play` に含める（独立音は鳴らさない）と決定 |

### 1.6 勝敗

| 音 ID | トリガー | 長さ | 優先度 |
|---|---|---|---|
| `se.win` | `status` が `playing`→`finished` かつ `winnerPlayerId === 自分` | 1200〜1600ms | **必須** |
| `se.lose` | `finished` かつ勝者が他人 | 1000〜1400ms | **必須** |
| `se.draw` | `status`→`draw`（`simultaneous` / `deadlock` 共通） | 900〜1200ms | 推奨 |
| `se.walkover` | `finishReason === "player_left"` の勝ち | 800〜1200ms | あると良い（`se.win` と分けるか §8 U3） |

### 1.7 UI

| 音 ID | トリガー | 長さ | 優先度 |
|---|---|---|---|
| `se.error` | `actionData.error`（HTTP 400 の日本語文言） | 180〜250ms | **必須** |
| `se.notify` | トースト表示（`toastStore`） | 100〜150ms | 推奨 |
| `se.join` | 待機室に参加者が増えた（`seat-list` の人数増） | 250〜350ms | 推奨 |
| `se.leave` | 退出通知（`lastLeft`） | 250〜350ms | 推奨 |
| `se.button` | ボタン押下全般 | 50〜80ms | あると良い（Phase 3。鳴らしすぎに注意） |

### 1.8 その他

| 音 ID | トリガー | 長さ | 優先度 | 備考 |
|---|---|---|---|---|
| `se.warn.lastcard` | 自分の手札が 2→1 枚 | 300〜500ms | あると良い | 宣言操作が無いゲームなので「警告」の意味づけは要検討（§8 U4） |
| `se.countdown` | 手番のカウントダウン | — | **不要** | 制限時間の実装が無い（実測） |

### 1.9 集計

| 優先度 | 本数 | 内訳 |
|---|---|---|
| 必須 | **10**（Phase 1） → 32（Phase 2 でアビリティ固有 22 を加算） | BGM 1・カード 3・アビリティ共通 1・手番 1・カード変化 1・勝敗 2・エラー 1 |
| 推奨 | 8 | `bgm.lobby` `bgm.waiting` `se.discard` `se.pass.mine` `se.pass.other` `se.draw` `se.notify` `se.join` |
| あると良い | 6 | `bgm.tension` `se.shuffle` `se.walkover` `se.leave` `se.button` `se.warn.lastcard` |
| 不要 | 2 | 場の色変化（`se.play` に含める）・カウントダウン（制限時間が無い） |

---

## 2. 技術方式の比較と決定

### 2.1 Web Audio API か `<audio>` 要素か

| 観点 | Web Audio API（`AudioContext` + `AudioBufferSourceNode`） | `<audio>` 要素 |
|---|---|---|
| 再生開始の精度 | `start(when, offset, duration)` でサンプル精度。連打・同時発音に強い | `currentTime` シーク。数十 ms のぶれ、連打で詰まる |
| 同時発音 | ノードを増やすだけで可能。ミックス・音量・ダッキングをノードで制御 | 要素を増やす必要。同時再生は実質 1 本ずつ |
| デコード後メモリ | PCM を保持（60s モノラル 48kHz float32 ≈ 11.5MB） | ストリーム再生でメモリ小 |
| ループ | `AudioBufferSourceNode.loop` は継ぎ目がきれい | `loop` 属性は Safari で微小なギャップが出ることがある（未確認） |
| 事前ロード | `fetch` → `decodeAudioData` を待機室で済ませられる | `preload="auto"` だが初回再生までにバッファリング待ち |
| 自動再生制約 | Chrome 71+ でポリシー対象。`resume()` が必要 | 同じくジェスチャ必要 |

**決定（D1）**: 効果音は Web Audio API、BGM は `<audio loop>` を `createMediaElementSource` で Web Audio のグラフに合流させる。

- 効果音: 短い・多い・同時に鳴る → AudioBuffer が正解。
- BGM: 90〜120 秒を PCM で持つと、モノラル 48kHz float32 で 90 秒 ≈ 17MB、ステレオ 120 秒 ≈ 46MB。モバイルでは避けたいのでストリーム再生。`<audio>` をミックスバスに繋げば、ダッキング（BGM を一時的に下げる）も Web Audio の `GainNode` でできる。
- 1 つの `AudioContext` をアプリ全体で共有する（複数作ると iOS で扱いが悪化する）。
- `AudioContext` は **ユーザー操作のコールバック内**で生成または `resume()` する（§2.4）。

> 未決定 U1: BGM を `<audio>` にするか `AudioBufferSourceNode` ループにするかは、Phase 1 で iOS 実機の継ぎ目・復帰挙動を測って確定する。`<audio>` は `MediaElementAudioSourceNode` に繋いだ時点で以降の出力が Web Audio 経由になるため、`connect()` の失敗（CORS・同一オリジン外）を検出したら AudioBuffer 方式へ切り替える。

### 2.2 スプライト化（1 ファイルにまとめて offset 再生）の是非

**決定（D2）**: **スプライト化しない**。

| 論点 | 判断 |
|---|---|
| リクエスト数 | 30 本程度。HTTP/3 の多重化と同じオリジン配信で、初回のみ。待機室でまとめて取るので実害が小さい |
| 差分更新 | スプライトは 1 音足すたびに全体を再エンコードし、キャッシュも無効になる。個別ファイルなら追加ファイルだけ |
| 再生精度 | MP3/Opus はフレーム単位のパディングがあり、offset の前後に 10〜20ms の余韻が乗る。短い UI 音では目立つ |
| メモリ | デコード後の合計 PCM は同じ。分割の利点なし |
| 実装コスト | offset 表の管理・再生成スクリプトが必要。個別ファイルは `new AudioBuffer` を Map に持つだけ |

例外: 効果音が 100 本を超えてリクエスト数が問題になったら再検討する（現時点の想定は 40 本前後）。

### 2.3 プリロード／デコードのタイミング

```
/ (ロビー)         : BGM 要素を作らない。AudioContext も作らない（最初のクリックで解錠）
  ↓ クリック（create_room / join）
/rooms/:code       : ここで解錠 + SFX 全件 fetch & decode（requestIdleCallback, timeout 2000ms）
                     → 対戦画面に入る時点で 0 fetch
/rooms/:code → 開始: bgm.battle を fetch して再生開始（ユーザーは既にクリック済み）
/game/:code        : 追加ロードなし。復帰・タブ非アクティブから戻ったら resume()
```

- 待機室は「対戦前に必ず通る」「ユーザーが既に操作している」ので、解錠と先読みの最適な場所。
- 直リンクで `/game/:code` に来た場合は待機室を通らない。この場合も最初の `pointerdown` / `keydown` で解錠し、その場で SFX を fetch する（初回だけ数百 ms 遅れる。§8 リスク）。
- `requestIdleCallback` が無い環境（Safari 古め）は `setTimeout(0)` にフォールバック。
- **SSR の HTML に `<link rel="preload" as="fetch">` を入れない**。初回表示のクリティカルパスに載せない。

### 2.4 自動再生ポリシーへの対処

事実（出典つき）:

- Chrome は Web Audio も自動再生ポリシーの対象（Chrome 71）。ページ読み込み前に作った `AudioContext` は `suspended` になり、ユーザー操作後に `resume()` が必要。逆に「ユーザーが操作済み」かつ「ソースノードの `start()` を呼ぶ」なら自動で resume される（Chrome の実装）。<https://developer.chrome.com/blog/web-audio-autoplay>
- MDN の要約は「コンテキストはユーザージェスチャの中で生成または resume する」。<https://developer.mozilla.org/en-US/docs/Web/API/Web_Audio_API/Best_practices>
- iOS Safari は `<video>` / `<audio>` にユーザージェスチャを要求する。iOS 10 以降、muted または音声トラックを持たない `<video>` だけが例外で、`<audio>` は今も操作が必要。<https://webkit.org/blog/6784/new-video-policies-for-ios/>
- iOS の Web Audio は「ジェスチャ内で `resume()`」に加えて、無音バッファを 1 回鳴らして解錠する手法が広く使われている（実装知見。仕様書の記述ではない）。<https://www.mattmontag.com/web/unlock-web-audio-in-safari-for-ios-and-macos>

**決定**:

1. 最初の `pointerdown` / `keydown` / `touchend` を `capture: true` で拾い、その中で `AudioContext` を生成（未生成なら）し `resume()` を呼ぶ。
2. 解錠時に 1 サンプルの無音バッファを `start(0)` する（iOS 対策）。
3. 解錠後もリスナーは残す。iOS はバックグラウンド復帰で `suspended` / `interrupted` に戻るため、`visibilitychange` / `pageshow` でもう一度解錠する。
4. 再生関数は「`state !== "running"` なら鳴らさずキューに積まない」— 無音のまま失敗を繰り返さない。`statechange` を購読して `data-audio-state` に反映する（テストで観測できるようにする）。
5. BGM は「解錠済み」のときだけ再生する。解錠前に画面遷移しても、次の操作で鳴り始める。

### 2.5 SSR との相性

- `app/**` はサーバーバンドルにも入る（`entry.server.tsx` → `createRequestHandler`）。**モジュールスコープで `window` / `document` / `Audio` / `AudioContext` を触らない。**
- 触るのは `useEffect` の中だけ。モジュールを分けるなら `app/audio/engine.ts` を **動的 import**（`await import("~/audio/engine")`）にして、SSR のモジュールグラフに載せない。
- BGM の `<audio>` 要素は JSX に書かない（SSR の HTML に出ると `preload` が走り、無音ダウンロードが発生する）。`useEffect` で `new Audio()` する。
- `typeof window === "undefined"` のガードは二重の保険として入れる（`import.meta.env.SSR` でも可）。
- Workers 側に音の処理は一切無い。`public/` の配信は Workers Assets が行う（`wrangler.jsonc` の `assets` はコメントアウトされているが、`@cloudflare/vite-plugin` がビルド時に静的アセットとして扱う。**実測**: 直近のビルド出力に `build/client/illust/Uno.png` があり、`public/` がクライアントの静的アセットとして出力される。本番 URL での配信は未確認）。

### 2.6 同時発音数とミキシング（ダッキング）

```
SFX  : AudioBufferSourceNode → sfxGain  ─┐
BGM  : MediaElementSource    → bgmGain  ─┼→ masterGain → destination
                                          ┘
```

| 項目 | 決定 |
|---|---|
| 同時発音 | SFX は最大 8 ボイス。超えたら最も古いボイスを `stop()` して奪う |
| 配布音の間引き | `se.deal` は 70ms 間隔で最大 7 枚。音量 0.35、同時 2 本まで。3 本目以降は捨てる |
| ダッキング | `se.win` / `se.lose` / 配布中は `bgmGain` を 0.5→0.18 へ 150ms で下げ、500ms で戻す（`setTargetAtTime`） |
| ミュート | `masterGain.gain = 0`。ノードは破棄しない（復帰を速くする） |

### 2.7 ブラウザ差

| 項目 | Chrome | Firefox | Safari（macOS） | iOS Safari |
|---|---|---|---|---|
| `AudioContext` の生成 | 可（suspended） | 可（suspended） | 可 | 可。ただしジェスチャ内でないと running にならない |
| `resume()` | ジェスチャ後 | ジェスチャ後 | ジェスチャ後 | **ジェスチャ内で呼ぶ必要が強い**。無音バッファ解錠を併用 |
| `start()` による自動 resume | あり（Chrome の実装） | なし | なし | なし |
| バックグラウンド復帰 | そのまま動くことが多い | 同 | 同 | `suspended` / `interrupted` になりやすい。再解錠が要る |
| マナーモード（消音スイッチ） | — | — | — | **Web Audio も無音になる**（検出不可。案内のみ） |
| デコード | MP3/Opus/AAC | MP3/Opus/AAC | MP3/AAC（Opus は 18.4 以降 Ogg、17.4 以降 WebM） | 同上。`decodeAudioData` は WebM Opus も通るが `canPlayType` が嘘をつく時期があった |

Opus の対応状況（実測ではない・出典）: caniuse は iOS Safari 18.4 以降を「対応」、それ以前は partial。<https://caniuse.com/opus>
WebKit の不整合の記録: <https://bugs.webkit.org/show_bug.cgi?id=238546>（iOS 17 まで WebM Opus が `<audio>` で鳴らない、`decodeAudioData` は通る、など）

---

## 3. 音量・設定

### 3.1 設定値

```jsonc
// localStorage: "numeris.audio.v1"
{ "bgm": 0.0, "sfx": 0.6, "muted": false, "reduced": false, "unlocked": true }
```

| キー | 意味 | 範囲 | 初期値 |
|---|---|---|---|
| `bgm` | BGM 音量（`bgmGain`） | 0〜1（UI は 0〜100%） | **0**（オフ） |
| `sfx` | 効果音音量（`sfxGain`） | 0〜1 | **0.6** |
| `muted` | 全体ミュート | bool | `false` |
| `reduced` | 「音を控える」 | bool | OS 設定から推定（§3.3） |
| `unlocked` | 解錠済みか（次回訪問時に即鳴らしてよいか） | bool | `false` |

**決定（D4）**: 初期値は **SFX オン（0.6）/ BGM オフ（0）**。

理由: BGM は「意図せず始まる音」で最も不快度が高く、自動再生制約とも衝突する。効果音はユーザー操作の結果なので許容されやすい。BGM は待機室と対戦ヘッダの「音」ボタンで 1 タップでオンにできる（オンにした値は保存する）。

### 3.2 保存先

`localStorage`（端末ごと）。DB に持たない — 音量は端末・環境依存で、アカウント同期の価値が無い。SSR では読めないので、初期描画は既定値で出し、`useEffect` で読み込んで反映する（音量スライダーが一瞬既定値に見えるのは許容）。

### 3.3 「音を控える」設定

- Web 標準に `prefers-reduced-sound` は無い（`prefers-reduced-motion` / `prefers-contrast` / `prefers-reduced-transparency` のみ）。**推測**: 動きを減らしたい層は刺激全体を減らしたい傾向があるとみて、`prefers-reduced-motion: reduce` のときは `reduced` の初期値を `true` にする。
- `reduced: true` の挙動: BGM は既定オフ（ユーザーが明示的にオンにすれば鳴る）、`se.warn.*` / `se.notify` / `bgm.tension` は鳴らさない、ダッキングは無効。**必須の音（カード操作・勝敗・エラー）は消さない** — 消すと「起きたことが分からない」になる。
- 設定 UI は待機室と対戦ヘッダの小さなトグル（アイコン + `aria-label="音"`）から。フル設定画面は Phase 3。

### 3.4 音とアクセシビリティ

- 既存の視覚キュー（手番バナー、パス通知、`ERROR 400` バッジ、`role="alert"`）は**消さない**。音は追加情報であって代替にしない。
- 音が鳴らなくても全操作が成立すること（自動再生ブロック時も同じ）。

---

## 4. 素材の調達とライセンス

### 4.1 候補ソース（CC0 / 商用可 / 表示義務なしを優先）

| # | ソース | ライセンス | 表示義務 | URL | 確認状況 |
|---|---|---|---|---|---|
| 1 | **Kenney**（UI Audio / Interface Sounds / Casino Audio / Impact Sounds / Music Jingles） | CC0（パブリックドメイン） | なし（任意でクレジット歓迎） | <https://kenney.nl/assets/category:Audio> | **実測**: サポートページに「all game assets ... are public domain licensed (CC0)」「Attribution is not required」<https://kenney.nl/support>。Music Jingles は 85 ファイル CC0（<https://kenney.nl/assets/music-jingles>） |
| 2 | **Freesound（CC0 フィルタ）** | CC0（ファイルごとに要確認） | なし | <https://freesound.org/search/?f=license:%22Creative+Commons+0%22> | **実測**: フィルタ URL が 200。FAQ に CC0 の説明あり <https://freesound.org/help/faq/>。**CC0 以外が混ざるので個別ページで都度確認** |
| 3 | **OpenGameArt（CC0 + Sound Effect で絞る）** | CC0（個別ページで要確認） | なし | <https://opengameart.org/art-search-advanced?field_art_licenses_tid%5B%5D=4&field_art_type_tid%5B%5D=13> | **実測**: 200。検索フォームに CC0 のチェックボックスがあることを確認 |
| 4 | **Pixabay（音楽・効果音）** | Pixabay Content License（商用可・改変可・表示義務なし。素材の再配布は不可） | なし | <https://pixabay.com/service/license-summary/> | **未確認**: curl では 403（bot ブロック）。ブラウザで本文を確認してから採用する |
| 5 | **sfxr / jsfxr**（8bit 効果音の生成ツール） | 生成物は自分のもの。ツール自体のライセンスは別 | なし | <https://sfxr.me/> | **実測**: 200 |
| 6 | **ffmpeg で合成**（サイン波・ノイズ・フィルタ） | 生成物は自分のもの | なし | — | **実測**: `/usr/bin/ffmpeg` あり |

**使わない候補**: FreePD（<https://freepd.com/>）は **2026-11-30 時点でサイト閉鎖**（実測: 「FreePD.com - Site Closed」）。CC0 音楽の定番として紹介されている記事が多いが、現在は取得できない。
CC BY 系（Incompetech など）は**表示義務がある**ので、混ぜるならクレジット画面が必須（§4.3）。

### 4.2 自作する場合

| 手段 | この環境での可否 | 備考 |
|---|---|---|
| **ffmpeg で合成** | **可**（実測） | サイン/ノイズ + `afade` で「ポン」「シュッ」程度の UI 音は作れる。BGM には向かない |
| **sfxr / jsfxr（ブラウザ）** | 可 | 8bit 系。22 種のアビリティ音をトーン統一するならこれが一番早い |
| **録音**（スマホ・USB マイク） | 可（機材次第） | カードを切る音・置く音は実録が最も自然。`ffmpeg` でトリム・正規化（`loudnorm`）・MP3 化 |
| **ComfyUI（AudioCraft / AudioGen / ACE-Step 等）** | **不可（この環境）** | 実測: `comfy` コマンド無し、`127.0.0.1:8188` 応答無し、GPU 無し（AMD 内蔵）。導入しても CPU 実行は非現実的 |
| **HeartMuLa（Suno 系の楽曲生成）** | **不可（この環境）** | 8GB VRAM 以上を推奨。この環境は GPU 無し |

**推奨**: BGM は CC0 素材（Kenney / OGA / Freesound）から選ぶ。効果音は「カード操作・UI は sfxr か ffmpeg で自作、勝敗は Kenney の jingle」の混成。自作すればライセンス確認の手間がゼロになり、トーンも揃う。

### 4.3 ライセンス表記の置き場所

- `modern/docs/audio-credits.md`（新規）に素材ごとの台帳を作る。CC0 でも出所は残す。

```md
| ファイル | 音 ID | 出所 URL | 作者 | ライセンス | 取得日 | 加工 |
|---|---|---|---|---|---|---|
| sfx/se.play.mp3 | se.play | https://... | 作者名 | CC0 1.0 | 2026-12-01 | トリム / -3dB |
```

- 表示義務のある素材を **1 つでも混ぜるなら**、ロビー下部から開けるクレジット画面（Phase 3。それまでは `docs/audio-credits.md` へのリンクで代替）を用意し、`docs/audio-credits.md` をそのまま表示する。
- **決まり**: ライセンスが「CC0」と確認できない素材は入れない。CC BY / BY-SA / BY-NC は採用しない（このゲームは非営利だが、後で公開範囲を変えたときに破綻するため）。

---

## 5. サイズと性能

### 5.1 実測サイズ（この環境の ffmpeg で 60 秒のモノラル素材を実際にエンコード）

| 形式 | ビットレート | 長さ | 実測サイズ | 60 秒あたりの目安 |
|---|---|---|---|---|
| MP3（libmp3lame） | 96 kbps mono | 60s | **704 KB** | 704 KB |
| AAC（.m4a） | 96 kbps mono | 60s | 718 KB | 718 KB |
| Opus（.opus） | 64 kbps mono | 60s | **433 KB** | 433 KB |
| Opus | 96 kbps mono | 60s | 650 KB | 650 KB |
| Opus | 128 kbps stereo | 60s | 671 KB | 671 KB |
| MP3 | 96 kbps mono | 0.4s（効果音） | **5.4 KB** | — |
| AAC | 96 kbps mono | 0.4s | 6.0 KB | — |
| Opus | 64 kbps mono | 0.4s | 4.2 KB | — |
| WAV（参考） | 48kHz mono | 0.4s | 37.6 KB | 使用しない |

### 5.2 形式の決定

**決定（D5）**: **MP3 96 kbps モノラルを単一形式**で開始する。

| 判断材料 | 内容 |
|---|---|
| 対応 | MP3 は Chrome / Firefox / Safari / iOS Safari のすべてで `decodeAudioData` と `<audio>` が動く。フォールバック分岐が不要 |
| サイズ | Opus 64k 比で約 1.6 倍（704KB vs 433KB）。Phase 2 までの総量なら許容範囲（§5.4） |
| 生成 | `ffmpeg` で一発。`opusenc` は無いが `libopus` は ffmpeg に含まれる（実測でエンコード成功） |
| Opus のリスク | Safari は 18.4 で Ogg/Opus 対応、17.4 で WebM/Opus 対応と新しく、`canPlayType` の不整合の歴史がある（§2.7）。**iOS 17 以前を切る判断ができない限り主形式にしない** |

Phase 3 でサイズが問題になったら「Opus（.opus）+ MP3 フォールバック」の 2 形式に拡張する。判定は `audio.canPlayType('audio/ogg; codecs="opus"')` と `decodeAudioData` の成否で行い、**両方成功したときだけ Opus を使う**。

### 5.3 Cloudflare Workers の静的アセットとして配信する場合の制約

| 項目 | 値 | 出典 |
|---|---|---|
| ファイル数/バージョン | Free 20,000 / Paid 100,000 | <https://developers.cloudflare.com/workers/platform/limits/>（実測で取得） |
| 1 ファイルの上限 | **25 MiB** | 同上 |
| 既定の `Cache-Control` | `public, max-age=0, must-revalidate`（`Authorization` / `Range` 付きリクエストを除く） | <https://developers.cloudflare.com/workers/static-assets/headers/>（実測で取得） |
| `ETag` | ファイル内容のハッシュ。`If-None-Match` で 304 | 同上 |
| キャッシュ | 初回アクセスで最寄りの Cloudflare 拠点にキャッシュ | <https://developers.cloudflare.com/workers/static-assets/> |
| 追加サービス | 不要（R2 も KV も要らない） | — |

- 既定では毎回 304 の確認が飛ぶ。音は「待機室で 1 回まとめて取る」ので実害は小さい。
- Phase 2 以降で気になったら `public/_headers` で `/sfx/*` に `Cache-Control: public, max-age=31536000, immutable` を付け、**ファイル名にバージョンを含める**（`se.play.v1.mp3`）。`_headers` は Workers の静的アセットでサポートされている（公式の Headers ドキュメントに `_headers` の記述あり）。パス一致の優先順位は実装時に実測すること。

### 5.4 総量の上限

| フェーズ | 内容 | 想定サイズ（MP3 96k） |
|---|---|---|
| Phase 1 | BGM 1 曲（90s）+ SFX 6 本 | 約 1.06MB + 40KB = **約 1.1MB** |
| Phase 2 | + アビリティ 22 本（平均 0.4s）+ 状態/UI 10 本 | +120KB + 55KB = **約 1.3MB** |
| Phase 3 | + BGM 2 曲 + 環境音 + 警告 | +1.4MB = **約 2.7MB** |

- **上限**: Phase 2 までは **1.5MB**、Phase 3 で **3MB** に改定する（または Opus 併用で 2MB 維持）。
- 1 ファイルの目安: SFX 3〜8KB、BGM 700KB〜1.1MB。

### 5.5 初回ロードを妨げない読み込み順

1. SSR の HTML・CSS・フォント・画像（`illust/` など）は現状どおり。
2. 音は**ハイドレーション後**に `requestIdleCallback`（timeout 2000ms）で開始。`<link rel=preload>` を付けない。
3. 待機室で SFX を全部 `fetch → decodeAudioData`。失敗したファイルは Map に入れず、再生時に再試行する（1 回だけ）。
4. BGM は対戦画面に入った時点で取得開始。`<audio preload="auto">` を effect 内で生成。
5. 画面遷移で `decodeAudioData` の結果を捨てない（モジュールスコープの Map に保持）。

---

## 6. 実装の段階分け

### Phase 1（最小）

**入れるもの**

- BGM 1 曲（`bgm.battle`、90s ループ）
- カード操作 3 音（`se.deal` / `se.draw` / `se.play`）
- 勝敗 2 音（`se.win` / `se.lose`）
- アビリティ共通 1 音（`se.ability`）
- エラー 1 音（`se.error`）

**構成**

- `app/game/domain/audioCue.ts`（純粋関数。`deriveAudioCues(prev, next, viewerId)` → `AudioCue[]`）
- `app/game/domain/audioSettings.ts`（既定値・parse・clamp・mute 判定）
- `app/audio/engine.ts`（ブラウザ専用。AudioContext・バッファ Map・再生・ダッキング）
- `app/audio/useGameAudio.ts`（`useEffect` で差分を購読して再生）
- `public/bgm/battle.mp3`、`public/sfx/{deal,draw,play,win,lose,ability,error}.mp3`
- `docs/audio-credits.md`

**受け入れ条件（鳴れば合格）**

1. 待機室を出て対戦画面に入り、開始配布で `se.deal` が**7 回**（他プレイヤー分は対象外）鳴る。
2. 自分が引くと `se.draw`、カードを出すと `se.play` が**各 1 回**鳴る。
3. アビリティ付きのカードを出すと `se.play` + `se.ability` が鳴る。
4. 勝つと `se.win`、負けると `se.lose` が鳴り、BGM が 150ms で下がって 500ms で戻る。
5. ルール違反（例: 出せないカード）で `se.error` が鳴る。
6. ミュート時は `AudioBufferSourceNode.start()` が**呼ばれない**（テストで観測）。
7. 直リンクで `/game` に入った場合、最初のクリックまで無音で、クリック後に鳴る（エラーを出さない）。
8. `prefers-reduced-motion: reduce` の環境で BGM が鳴らない（SFX は鳴る）。
9. 追加した純粋関数のテストが通り、既存テストの件数が減らない。

### Phase 2（アビリティ 22 種と状態音）

**入れるもの**

- `se.ability.<name>` 22 本（`public/sfx/ability/<abilityName>.mp3`）
- `se.shuffle` / `se.discard` / `se.pass.mine` / `se.pass.other` / `se.turn.mine` / `se.card.transform`
- `se.draw`（引き分け）/ `se.walkover` / `se.join` / `se.leave` / `se.notify`
- BGM 2 曲目（`bgm.waiting`。ロビーと共用）

**受け入れ条件**

1. 22 種それぞれのカードを出し、`abilityName` に対応する音が鳴る（22/22 を手動チェックリストで確認）。
2. `curse` / `prism` で手札の能力名が変わったとき `se.card.transform` が鳴る。
3. パスすると自分は `se.pass.mine`、他人のパスは `se.pass.other`。
4. 自分の手番になったときだけ `se.turn.mine`（他人の手番では鳴らない）。
5. 引き分け（同時上がり／デッドロック）で `se.draw`。
6. 退出による不戦勝で `se.walkover`（または `se.win`）が鳴り、`se.lose` は鳴らない。
7. 音が増えても総量が 1.5MB 以下。

### Phase 3（環境音・ダッキング・設定画面）

**入れるもの**

- `bgm.lobby` / `bgm.tension`、環境音（観客・室内のざわめき）
- ダッキングの調整、BGM クロスフェード
- 設定画面（BGM / SFX スライダー、ミュート、音を控える）
- クレジット画面（`docs/audio-credits.md` を表示）
- `se.warn.lastcard` / `se.button`
- 必要なら Opus 併用で容量削減

**受け入れ条件**

1. BGM が画面遷移で 300ms クロスフェードし、無音の切れ目がない。
2. 設定画面で音量を変えると即座に反映され、リロード後も保持される。
3. クレジット画面がロビーから開け、`docs/audio-credits.md` の全素材が載っている。
4. Phase 3 の総量が上限（3MB）以下。

---

## 7. テスト方法

### 7.1 なぜ「聞こえない」前提で設計するか

- CI/Playwright は音を判定できない。ヘッドレスでは `AudioContext` が動いても出力は無い。
- vitest は `environment: "node"`（実測）なので、DOM も Web Audio も無い。**音の判定ロジックは純粋関数に切り出す**（`animation.ts` / `selection.ts` と同じ方針）。

### 7.2 3 層で確かめる

| 層 | 何を確かめるか | 方法 |
|---|---|---|
| ① 純粋関数 | 「この状態変化で、この音 ID が、この回数」 | `deriveAudioCues` のユニットテスト（node） |
| ② 再生アダプタ | 「キューが来たら `start()` が呼ばれる／ミュートなら呼ばれない」 | `AudioPort` インターフェースを定義し、テストでは偽実装を注入 |
| ③ 実画面 | 「操作したら音が鳴る／鳴らない」 | `data-audio-cue` / `window.__audioLog` を DOM で観測 + 手動チェック |

### 7.3 ① 純粋関数のテスト（主戦場）

```ts
// app/game/domain/audioCue.test.ts（案）
const cues = deriveAudioCues(prevState, nextState, myPlayerId);
expect(cues.map((c) => c.id)).toEqual(["se.draw"]);
```

固定するケース:

- 手札に id が 1 枚増えた → `se.draw` 1 件
- 開始配布（7 枚一気に増えた） → `se.deal`（`dealing` 中は `se.draw` を出さない）
- `discardPile[0].id` が変わった → `se.play` 1 件
- `abilityName` が `curse` に変わった → `se.card.transform` 1 件（`se.play` ではない）
- `status` が `finished` かつ勝者が自分 → `se.win`。他人 → `se.lose`
- `status` が `draw` → `se.draw`。同時に `se.win` を出さない
- `lastPassed.playerId` が自分／他人 → `se.pass.mine` / `se.pass.other`
- `currentTurnPlayerId` が自分に変わった → `se.turn.mine`。他人の手番では出さない
- 同じ state を 2 回流しても 0 件（冪等。`prevHandIds` のような ref を持ち込まない）

**重要**: `prev` を渡す設計にする。`useRef` に状態を持たせると純粋関数でテストできなくなる。

### 7.4 ② 再生アダプタのテスト

```ts
// app/audio/engine.test.ts（案）
const port = createFakeAudioPort();       // start() の呼び出しを記録するだけ
await playCues([{ id: "se.play", gain: 1 }], { muted: false }, port);
expect(port.started).toEqual(["se.play"]);
```

- `muted: true` / `bgm: 0` / `reduced: true` のそれぞれで、**鳴らしてはいけない音が `start()` されない**ことを固定する（`se.notify` は `reduced` で鳴らない、など）。
- `AudioPort` は `start(bufferKey, { when, gain })` / `resume()` / `state()` の 3〜4 メソッドだけにする（Web Audio をモックしない）。

### 7.5 ③ 実画面での観測

- 再生時に `document.documentElement.dataset.audioCue` を直近の音 ID に、`dataset.audioState` を `running` / `suspended` にする。
- 検証用に `window.__audioLog: Array<{ id, at, ok }>` へ push する（本番でも残す。10 件まで）。
- ミュート時は `dataset.audioCue` を `"muted:<id>"` にし、`__audioLog` には `ok: false` で積む — 「鳴らそうとしたが鳴らさなかった」を観測できる。
- Playwright を使う場合（現状未導入。導入は Phase 2 以降で判断）: `chromium.launch({ args: ["--autoplay-policy=no-user-gesture-required"] })` を付け、`page.click` を必ず挟んでから `window.__audioLog` を読む。
- **音を聴く確認は手動**（下記）。

### 7.6 手動チェックリスト

| # | 操作 | 期待 |
|---|---|---|
| 1 | ロビーで「部屋を作る」を押す | クリック音（Phase 3）。`data-audio-state` が `running` |
| 2 | 待機室に入る | 参加音（`se.join`）。エラーが出ない |
| 3 | ホストが開始 | 配布で `se.deal` が 7 回。BGM 開始 |
| 4 | 山札をクリック | `se.draw`。カードの飛翔と同時 |
| 5 | カードを選んで出す | `se.play`。着地で鳴る |
| 6 | 能力カードを出す | `se.play` + `se.ability`（Phase 2 は固有音） |
| 7 | 出せないカードを出そうとする | `se.error` + `ERROR 400` 表示 |
| 8 | パス | 自分: `se.pass.mine` / 相手: `se.pass.other` |
| 9 | 手番が回ってくる | `se.turn.mine`（相手の手番では鳴らない） |
| 10 | 勝つ | `se.win` + BGM ダッキング |
| 11 | 負ける | `se.lose` + BGM ダッキング |
| 12 | ミュートにする | 以後すべて無音。`__audioLog` は `ok:false` |
| 13 | リロード | 設定が保持されている |
| 14 | タブを裏→表 | BGM が復帰する（iOS は特に確認） |
| 15 | iOS 実機（マナーモード OFF） | すべて鳴る |
| 16 | iOS 実機（マナーモード ON） | 鳴らない（仕様）。エラーは出ない |

---

## 8. リスクと未決定事項

### 8.1 リスク

| リスク | 影響 | 対策 |
|---|---|---|
| 自動再生ポリシーで「最初の操作まで無音」 | 直リンクで入った人が「音が無いゲーム」と誤解する | 解錠を最初の `pointerdown` / `keydown` で行う。待機室を通る導線では解錠済み。無音時はガイドに「画面をタップすると音が出ます」を 1 行出す（Phase 1） |
| iOS のマナーモード（消音スイッチ ON） | Web Audio が無音。検出手段が無い | 検出しない。設定画面に「端末が消音になっていないか確認してください」と書く（Phase 3） |
| モバイルでの遅延・途切れ | 効果音が操作から遅れて鳴る／BGM が飛ぶ | 待機室で decode 完了。`createMediaElementSource` 失敗時は AudioBuffer 方式へ。バックグラウンド復帰で再解錠 |
| タブ復帰後に音が戻らない | 無音のまま | `visibilitychange` / `pageshow` で `resume()` + 無音バッファ |
| 素材ライセンスの確認漏れ | 公開時にクレジット不足・削除要求 | CC0 以外を入れない。`audio-credits.md` に URL・取得日・加工を記録。採用時にチェックリスト |
| 容量増加で初回ロードが重くなる | モバイル回線で待たされる | 音はハイドロ後の遅延ロード。Phase 2 まで 1.5MB 上限。超えたら Opus 併用 |
| 配布音の連打で不快 | 7 枚 × 70ms で音が重なる | 音量 0.35・同時 2 本・3 本目以降は捨てる |
| `MediaElementAudioSourceNode` で CORS エラー | BGM が鳴らない | 同一オリジン配信なので通常は問題ない。`connect()` を try/catch し、失敗時は AudioBuffer 方式へ |

### 8.2 未決定事項（判断期限つき）

| # | 未決定 | 選択肢 | 期限 |
|---|---|---|---|
| U1 | BGM の再生方式 | `<audio>` + MediaElementSource / `AudioBufferSourceNode.loop` | Phase 1 実装時（iOS 実機の継ぎ目と復帰で決める） |
| U2 | 初期音量の最終値 | SFX 0.6 / BGM 0（案） / SFX 0.4 / BGM 0.15 | Phase 1 完了時（デザイン確認） |
| U3 | 効果音のトーン | 8bit（sfxr 自作） / アコースティック（CC0 素材） / 混成 | Phase 1 の素材選定時 |
| U4 | 残り 1 枚の警告を入れるか | 入れる / 入れない | Phase 2（宣言操作が無いゲームで「警告」が過剰にならないか確認） |
| U5 | シャッフル音の検出方法 | `game_events` に `deck_reshuffled` を追加 / `GameState` に `lastReshuffleTurn` を追加 / 検出しない | Phase 2（現状はサーバーに信号が無い） |
| U6 | 総容量の上限 | 2MB 維持（Opus 併用） / 3MB に改定 | Phase 3 着手時 |
| U7 | 設定画面の範囲 | スライダー 2 本 + ミュート / プリセット 3 段（小・中・大）/ 環境音の個別 ON-OFF | Phase 3 |
| U8 | 不戦勝の音 | `se.win` と同じ / `se.walkover` を別に用意 | Phase 2 |

---

## 9. 決定事項（まとめ）

| # | 決定 | 理由 |
|---|---|---|
| D1 | 効果音は Web Audio API、BGM は `<audio loop>` + `createMediaElementSource`。`AudioContext` は 1 つを共有 | 効果音は同時発音と精度、BGM はメモリ（PCM 化を避ける） |
| D2 | スプライト化しない（個別ファイル） | 差分更新・精度・実装コスト。40 本程度ならリクエスト数は問題にならない |
| D3 | 音の判定は純粋関数 `deriveAudioCues(prev, next, viewerId)` に集約 | vitest が node 環境で DOM が無い。既存の `animation.ts` / `selection.ts` と同じ方針 |
| D4 | 初期値は SFX 0.6 / BGM 0（オフ）。`localStorage: numeris.audio.v1` | BGM の意図しない自動再生を避ける。SFX は操作の結果なので許容 |
| D5 | MP3 96kbps モノラル単一形式 | 全ブラウザで確実。Opus は Safari の対応が新しく、`canPlayType` の歴史的な不整合がある |
| D6 | 素材は CC0 のみ。CC BY / BY-SA / BY-NC は入れない。台帳は `docs/audio-credits.md` | 表示義務の管理コストをゼロにする。後で公開範囲を変えても破綻しない |
| D7 | 22 種のアビリティ音は Phase 2 で固有音（`public/sfx/ability/<abilityName>.mp3`）。Phase 1 は共通 1 音 | 素材調達とレビューを段階化。命名は `illust/` と揃える |
| D8 | 検証は「純粋関数のユニットテスト + `AudioPort` の偽実装 + `data-audio-cue` / `window.__audioLog` + 手動チェックリスト」。Playwright は現状未導入なので Phase 1 では追加しない | 音は CI で判定できない。ロジックと再生を分離して観測可能にする |
| D9 | 待機室で SFX を全件 fetch + decode、対戦画面では 0 fetch。`preload` を SSR HTML に置かない | 初回表示を妨げず、対戦中の遅延を無くす |
| D10 | 場の色変化とカウントダウンには音を割り当てない | `se.play` に含まれる／制限時間が存在しない |

---

## 10. 次の一手（実装するとき）

1. Phase 1 の 6 音 + BGM 1 曲を選ぶ（Kenney の UI Audio / Music Jingles、sfxr で自作）。`docs/audio-credits.md` を作る。
2. `audioCue.ts` + `audioCue.test.ts` を先に書く（再生はまだ作らない）。
3. `audioSettings.ts` + テスト。
4. `AudioPort` と偽実装、`engine.ts`（解錠・decode・再生・ダッキング）。
5. 待機室で先読み、対戦画面で `useGameAudio`。
6. 手動チェックリスト（§7.6）を実機で通す。iOS は必ず実機。
7. Phase 1 の受け入れ条件 9 項目を確認し、`typecheck` / `test` / `build` を通す。

---

## 付録: 出典

- Chrome の自動再生ポリシー（Web Audio は Chrome 71 から）: <https://developer.chrome.com/blog/web-audio-autoplay>
- Chrome の自動再生ポリシー全般: <https://developer.chrome.com/blog/autoplay>
- MDN Web Audio のベストプラクティス: <https://developer.mozilla.org/en-US/docs/Web/API/Web_Audio_API/Best_practices>
- MDN 自動再生ガイド: <https://developer.mozilla.org/en-US/docs/Web/Media/Guides/Autoplay>
- iOS の `<video>` / `<audio>` ポリシー: <https://webkit.org/blog/6784/new-video-policies-for-ios/>
- macOS の自動再生ポリシー: <https://webkit.org/blog/7734/auto-play-policy-changes-for-macos/>
- iOS の Web Audio 解錠（実装知見）: <https://www.mattmontag.com/web/unlock-web-audio-in-safari-for-ios-and-macos>
- Opus のブラウザ対応: <https://caniuse.com/opus>
- WebKit の WebM Opus 不整合: <https://bugs.webkit.org/show_bug.cgi?id=238546>
- Cloudflare Workers の制限: <https://developers.cloudflare.com/workers/platform/limits/>
- Workers 静的アセットの既定ヘッダー: <https://developers.cloudflare.com/workers/static-assets/headers/>
- Kenney のライセンス（CC0・表示義務なし）: <https://kenney.nl/support>
- Freesound のライセンス FAQ: <https://freesound.org/help/faq/>
