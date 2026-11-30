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
8. **素材は自作（手続き生成）**。BPM 64 × 8 小節 = 30.000 秒ループを `modern/tools/audio/make_audio.py` で生成。効果音は柔らかい木質・ベル・空気感（§11）。試作 4 本の実測は §11.4。

**決めていないこと**
- BGM の最終方式（`<audio>` か AudioBuffer か）＝ Phase 1 の iOS 実機で確定（§8.2 U1）
- 初期音量の最終値（デザイン確認。U2）
- シャッフル音の検出方法（サーバーに信号が無い。U5）
- 総容量の上限（Phase 3 で 3MB に上げるか。U6）

**Phase 1 の規模**: 音 8 本（BGM 1 + SFX 7）で **約 1.1MB**（90 秒 BGM 前提）。**§11 の試作で 30 秒ループが作れたので、実測ベースでは約 0.42MB**。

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
| **ffmpeg で合成** | **可**（実測） | `sine` / `anoisesrc` / `aecho` / `chorus` / `tremolo` / `afreqshift` が使える。ただし ffmpeg の `sine` は 1 本ずつしか作れず、和音の合成には向かない |
| **sfxr / jsfxr（ブラウザ）** | 可 | 8bit 系。**採らない**（チルから外れる。§11.7 U3） |
| **録音**（スマホ・USB マイク） | 可（機材次第） | カードを切る音・置く音は実録が最も自然。`ffmpeg` でトリム・正規化（`loudnorm`）・MP3 化 |
| **手続き生成（Python 標準ライブラリ + ffmpeg）** | **可（実測・推奨）** | `wave` + `math` で加算合成・FM・フィルタを自前実装し、ffmpeg で MP3 化する。**30 秒 BGM + 効果音 3 本を 2.6 秒で再生成**（§11）。numpy / scipy は不要 |
| **ComfyUI（AudioCraft / AudioGen / ACE-Step 等）** | **不可（この環境）** | 実測: `comfy` コマンド無し、`127.0.0.1:8188` 応答無し、GPU 無し（AMD 内蔵）。導入しても CPU 実行は非現実的 |
| **HeartMuLa（Suno 系の楽曲生成）** | **不可（この環境）** | 重みは Apache 2.0 だが **NVIDIA GPU 必須**（公式インストールページ: 量子化で 16GB / 推奨 24GB。<https://heart-mula.com/install>）。本機は `nvidia-smi` なし・AMD Phoenix1 内蔵。Web 版の商用利用は有料プラン |

**推奨（§11 で確定）**: **手続き生成で自作する**。`modern/tools/audio/make_audio.py` が BGM と効果音を同じシンセ関数から作り、ライセンス確認が「自作」1 行で済み、トーンも揃う。30 秒 BGM が 0.35MB（実測）。
CC0 素材（OGA のチル曲）は**差し替え候補**として残す（§11.8）。Kenney にはループする楽曲が無く、ジングルだけなので BGM には使えない。

**音楽生成AIの評価（2026-11-30 追記、別文書）**: 「ランタイムに組み込む」と「制作工程で使う」を分け、手続き生成／CC0／ローカルAI／レンタルGPU／クラウドAPI の 5 案を `docs/audio-ai-evaluation.md` で比較した。結論は **ランタイム組込みは不採用**（Suno に公開 API が無く、生成の遅延と課金がセッション数に比例し、外部障害がそのままゲームの不具合になる）、**制作工程も Phase 1 は手続き生成のまま**（継ぎ目 0.16× と md5 一致の再現性を AI が満たせない）。比較するなら Stable Audio（$0.08/生成）か Suno Pro（$10/月、Loop モードあり）を 1 回だけ試す。HeartMuLa の要件は公式ページで **NVIDIA 必須・VRAM 16GB（量子化）/ 推奨 24GB・RAM 32GB** と確認し、本機では実行不可と確定した。MusicGen の重みは **CC-BY-NC-4.0 で商用不可**、ACE-Step 1.5 は **MIT で商用可**（CPU 速度は未測定）で、ローカル実行の第一候補は後者。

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
| Phase 1（§11 の試作値で再計算） | BGM 1 曲（**30s**）+ SFX 7 本 | 353KB + 約 66KB = **約 0.42MB**（実測） |
| Phase 2 | + アビリティ 22 本（平均 0.4s）+ 状態/UI 10 本 | +120KB + 55KB = **約 1.3MB** |
| Phase 3 | + BGM 2 曲 + 環境音 + 警告 | +1.4MB = **約 2.7MB** |

- **上限**: Phase 2 までは **1.5MB**、Phase 3 で **3MB** に改定する（または Opus 併用で 2MB 維持）。
- 1 ファイルの目安: SFX 3〜8KB（ベル系は 20KB 前後）、BGM 30 秒 353KB / 90 秒 700KB〜1.1MB。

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
| ~~U3~~ | ~~効果音のトーン~~ **決定（D11/D12）** | 手続き生成で「柔らかい木質・ベル・空気感」。8bit（sfxr）は採らない。実測は §11.3 | 2026-11-30 確定 |
| U4 | 残り 1 枚の警告を入れるか | 入れる / 入れない | Phase 2（宣言操作が無いゲームで「警告」が過剰にならないか確認） |
| U5 | シャッフル音の検出方法 | `game_events` に `deck_reshuffled` を追加 / `GameState` に `lastReshuffleTurn` を追加 / 検出しない | Phase 2（現状はサーバーに信号が無い） |
| U6 | 総容量の上限 | 2MB 維持（Opus 併用） / 3MB に改定 | Phase 3 着手時 |
| U7 | 設定画面の範囲 | スライダー 2 本 + ミュート / プリセット 3 段（小・中・大）/ 環境音の個別 ON-OFF | Phase 3 |
| U8 | 不戦勝の音 | `se.win` と同じ / `se.walkover` を別に用意 | Phase 2 |
| U9 | 30 秒ループ 1 曲を 3 画面（ロビー・待機室・対戦）で共用するか、画面ごとに曲を分けるか | 共用 / 2 曲目を同じスクリプトで追加 | Phase 2（§11.6） |

---

## 9. 決定事項（まとめ）

| # | 決定 | 理由 |
|---|---|---|
| D1 | 効果音は Web Audio API、BGM は `<audio loop>` + `createMediaElementSource`。`AudioContext` は 1 つを共有 | 効果音は同時発音と精度、BGM はメモリ（PCM 化を避ける） |
| D2 | スプライト化しない（個別ファイル） | 差分更新・精度・実装コスト。40 本程度ならリクエスト数は問題にならない |
| D3 | 音の判定は純粋関数 `deriveAudioCues(prev, next, viewerId)` に集約 | vitest が node 環境で DOM が無い。既存の `animation.ts` / `selection.ts` と同じ方針 |
| D4 | 初期値は SFX 0.6 / BGM **0.3（オン）**。`localStorage: numeris.audio.v1` | 2026-11-30 にユーザー判断で既定オンへ変更。0.5 ではなく 0.3 にして初訪問で大きすぎない音量にし、ブラウザの自動再生ポリシーで実際に鳴るのは最初の操作後 |
| D5 | MP3 96kbps モノラル単一形式 | 全ブラウザで確実。Opus は Safari の対応が新しく、`canPlayType` の歴史的な不整合がある |
| D6 | 素材は CC0 のみ。CC BY / BY-SA / BY-NC は入れない。台帳は `docs/audio-credits.md` | 表示義務の管理コストをゼロにする。後で公開範囲を変えても破綻しない |
| D7 | 22 種のアビリティ音は Phase 2 で固有音（`public/sfx/ability/<abilityName>.mp3`）。Phase 1 は共通 1 音 | 素材調達とレビューを段階化。命名は `illust/` と揃える |
| D8 | 検証は「純粋関数のユニットテスト + `AudioPort` の偽実装 + `data-audio-cue` / `window.__audioLog` + 手動チェックリスト」。Playwright は現状未導入なので Phase 1 では追加しない | 音は CI で判定できない。ロジックと再生を分離して観測可能にする |
| D9 | 待機室で SFX を全件 fetch + decode、対戦画面では 0 fetch。`preload` を SSR HTML に置かない | 初回表示を妨げず、対戦中の遅延を無くす |
| D10 | 場の色変化とカウントダウンには音を割り当てない | `se.play` に含まれる／制限時間が存在しない |
| D11 | **素材は自作（手続き生成）**。BGM は BPM 64 × 8 小節 = 30.000 秒ループ、`modern/tools/audio/make_audio.py` で再生成。試作は `modern/cache/audio-proto/`（追跡外） | 課金ゼロ・ライセンス管理ゼロ・継ぎ目とトーンを自分で決められる（§11） |
| D12 | 効果音は**減衰する共振 + 帯域を絞ったノイズ**で作る（硬いクリックを使わない）。木質 / 空気+ベル / ベルアルペジオの 3 系統 | 「チル」の世界観に合わせる。硬質なカード音は方向性に反する（§11.3） |
| D13 | **BGM は P3 upbeat（104BPM・30 秒ループ）を採用**（2026-11-30 試聴）。V1〜V3・P1/P2 は候補として保持 | ユーザー試聴で決定。テンポがあり対戦の進行に合う。§12 に実装方針 |

---

## 10. 次の一手（実装するとき）

1. `modern/tools/audio/make_audio.py` で Phase 1 の 8 音を作る（BGM 1 + `se.deal` / `se.draw` / `se.play` / `se.win` / `se.lose` / `se.ability` / `se.error`）。`docs/audio-credits.md` は「自作」1 行 + 生成コマンドで足りる。**まず本人に試作 4 本を聴いてもらい、方向性の合否を取る**（自分では聴けない）。
2. `audioCue.ts` + `audioCue.test.ts` を先に書く（再生はまだ作らない）。
3. `audioSettings.ts` + テスト。
4. `AudioPort` と偽実装、`engine.ts`（解錠・decode・再生・ダッキング）。
5. 待機室で先読み、対戦画面で `useGameAudio`。
6. 手動チェックリスト（§7.6）を実機で通す。iOS は必ず実機。
7. Phase 1 の受け入れ条件 9 項目を確認し、`typecheck` / `test` / `build` を通す。

---

## 11. 素材の作り方（チルい方向性）

2026-11-30 追加。**方向性は「チル」で確定**（ローファイ・チルホップ寄り、長時間聴ける、うるさくない）。効果音は硬質な「カードのクリック音」ではなく、柔らかい木質・ベル・空気感。この章は「何を作るか」（§1）ではなく**「どう作るか」**。

### 11.1 3 案の比較と推奨

| 案 | この環境で今すぐ作れるか | 実測 | BGM のサイズ（実測） | ライセンス | チルへの到達 |
|---|---|---|---|---|---|
| **A. 手続き生成**（ffmpeg 相当の DSP を標準ライブラリ Python で実装） | **可** | 30.000 秒の BGM を **2.6 秒**で再生成（`time python3 …`）。効果音 3 本も同時生成 | **0.35MB**（実測 360,803 B） | **完全フリー**（自作。素材由来の権利が無い） | 帯域配分が CC0 のチル曲と **±2.0 dB 以内**（§11.4） |
| **B. CC0 素材** | 可（DL して使う） | OpenGameArt に実在を確認<br>・`Chill lofi inspired [loop edit]`（`.ogg` **97.2s / 2.36MB**）<br>・`Japanese Lofi HipHop Track`（`.mp3` **150.3s / 3.44MB**）<br>どちらもページに CC0 バッジ | 96k mono 化で **約 1.1MB**（97s） | CC0（ページで確認） | 音源自体は「本物」。ただし**他人の曲**で、テンポ・長さ・雰囲気が固定。商用可だが再配布条件は素材ごと |
| **C. AI 生成** | **不可（この環境）** | HeartMuLa は Apache 2.0（2026-01-20 に更新）だが **NVIDIA GPU 16GB 以上**が必須。本機は `nvidia-smi` なし・AMD Phoenix1 内蔵。<br>Web 版 heartmula.com は商用利用が Pro/Business プラン＝**有料**（契約しない） | — | Apache 2.0（生成物に制限なし） | 品質は**未知**（この環境で聴けない・作れない） |

**推奨: A（手続き生成）。** 理由は 4 つ。

1. **この環境で今すぐ作れて、課金がゼロ**。`ffmpeg` と Python 標準ライブラリだけで完結し、外部依存もランタイムも増えない。
2. **ライセンス管理が消える**。自作なので `docs/audio-credits.md` は「自作」1 行で済み、CC0 判定のミスで公開後に止まるリスクが無い。
3. **ループ長と継ぎ目を自分で決められる**。BPM 64 × 8 小節 = 30.000 秒ちょうどに設計でき、末尾を先頭へ折り返して継ぎ目を消せる（§11.4）。B は曲のテンポが固定で、ループ長を 30 秒に合わせると中途半端な位置で切るしかない。
4. **BGM と効果音の音色を同じエンジンで揃えられる**。B だと BGM は他人の曲、効果音は Kenney／自作という混成になり、トーンが揃わない。C は生成ごとに音色が変わるので 22 種の効果音の統一に向かない。

B は捨てない。**「A で作った曲が好みに合わなかったときの差し替え候補」**として §11.8 に実在 URL を残す。C は将来 GPU のあるマシンで再検討（この環境では実行不可、と確定）。

**AI 生成の追加評価（2026-11-30 追記）**: 上の 3 案比較を、クラウドAPI と レンタルGPU を加えた 5 案に広げ、**ランタイム組込み**と**制作工程**を分けて `docs/audio-ai-evaluation.md` で評価した（料金・規約はすべて 2026-11-30 取得）。結論は上の推奨を変えない — **Phase 1 は A のまま**、AI は「A が好みに合わなかったときの比較相手」として保留。ロックが解ける条件は継ぎ目 0.3 倍以下・小節グリッド一致・5 回ループで継ぎ目を指摘されないこと（同文書 §7）。C については前提を 2 つ訂正した: HeartMuLa は公式ページで **NVIDIA 必須・VRAM 16GB（量子化）/ 推奨 24GB・RAM 32GB** と明記（`--lazy_load` の 8GB は最良ケース）、MusicGen の重みは **CC-BY-NC-4.0 で商用不可**。ローカル実行の現実的な第一候補は **ACE-Step 1.5（MIT、CPU 対応、repaint で継ぎ目を直せる、seed 固定で再現可）** で、その CPU 速度だけが未測定（モデル 10.09GB が 2GB の取得上限を超えるため今回は落としていない）。

「Kenney にチルいループ曲は無い」ことも実測した。Audio カテゴリの 13 パックは UI / 効果音 / `music-jingles`（短いジングル）で、**ループする楽曲は無い**（<https://kenney.nl/assets/category:Audio>）。BGM を CC0 で賄うなら OpenGameArt か Freesound になる。

### 11.2 手続き生成のレシピ（実測どおり）

```
サンプルレート 44100 Hz / モノラル / 16bit
BPM 64、4/4、8 小節 = 30.000 秒 = 1,323,000 サンプル（端数なし）
```

テンポを 64 BPM にしたのは、**30.000 秒を整数小節で割り切るため**（1 小節 3.75 秒 × 8）。ループ長が半端だと継ぎ目で拍がずれる。

コード進行（F を主音に、ii–V で戻る 8 小節）:

| 小節 | コード | ボイシング（MIDI） | ベース |
|---|---|---|---|
| 1 | Fmaj7 | 53 57 60 64 | F2 (41) |
| 2 | Am7 | 57 60 64 67 | A2 (45) |
| 3 | Dm7 | 50 53 57 60 | D2 (38) |
| 4 | Gm7 | 55 58 62 65 | G2 (43) |
| 5 | Fmaj7 | 53 57 60 64 | F2 |
| 6 | Am7 | 57 60 64 67 | A2 |
| 7 | Bbmaj7 | 58 62 65 69 | Bb2 (46) |
| 8 | C7 | 60 64 67 70 | C3 (48) |

**実測（Goertzel で各小節のベース基音を確認）**: 設計したルートの振幅は、半音上の探査音に対して **27〜516 倍**。8 小節すべてでコード進行が設計どおりに入っている。

音作り:

| 要素 | 作り方 | 意図 |
|---|---|---|
| エレピ | 基音 + 2/3/4.17 倍音の加算合成、指数減衰 τ=1.15s、アタック 7ms、コード内で 12ms ずつずらす | 甘いローズ。ずらしで「転がる」感じ |
| ベース | サイン + 弱い 2 倍音、アタック 15ms、1 拍目と 3 拍目 | 丸くて邪魔をしない低域 |
| パッド | デチューンした 3 本のサイン、アタック 450ms、0.23Hz のトレモロ | 「空気」だけ足す。音量はごく小さい |
| ドラム | キック（48→128Hz のピッチスイープ、τ=0.16s）・スネア（ノイズ + 186Hz）・8 分ハット | 控えめ。2・4 にスネア、小節末のハットは抜く |
| テープヒス | 白色ノイズ → 4.2kHz の 2 段 LP → 320Hz HP、目標 -50dBFS | ローファイの「空気」 |
| 盤面ノイズ | 1 秒 6 個の微小インパルス（0.002〜0.010、8 サンプル減衰） | レコードの傷 |
| テープワウ | 全体に 0.55Hz / 0.3% の可変ディレイ | ピッチがゆっくり揺れる |

フィルタチェーン（実装は 1 次 IIR を 2 段。ffmpeg で書くなら `lowpass=f=5600,lowpass=f=6800,highpass=f=34` 相当）:

```
ミックス → LP 5600Hz → LP 6800Hz → HP 34Hz → tanh ソフトクリップ(drive 1.15) → ピーク -3.0 dBFS
```

**ループの継ぎ目対策（重要）**: 30 秒ぶんを 32.5 秒レンダリングし、**末尾 2.5 秒を先頭に加算してから 30 秒に切る**。減衰しきっていない余韻が先頭に回り込むので、継ぎ目で「音が切れる」ことがない。

### 11.3 効果音の設計方針（チルい音色）

硬いクリック（矩形波・短いノイズ）を使わず、**減衰する共振**と**帯域を絞ったノイズ**で作る。3 本とも 2ms のフェードを前後に置き、プツッを防ぐ。

| 音 ID | 音色 | 作り方 | 長さ | 実測サイズ | 帯域の重心（実測） |
|---|---|---|---|---|---|
| `se.play` | 木質のコツッ | 392Hz と 1031Hz の減衰共振（τ=45ms / 22ms）+ 4ms のノイズ → LP 3500 | 200ms | 3,134 B | 500–2000Hz が -29.8dB で最強。6kHz 以上は -65dB |
| `se.draw` | 空気のスウッシュ + 小金 | ノイズを 700→3000Hz へ帯域スイープ（0.26s、山なりの包絡）+ C6(1046Hz) のベル | 450ms | 6,269 B | 500–2000 と 2000–6000 がほぼ同量（-29.9 / -31.2） |
| `se.win` | ベルのアルペジオ | FM ベル（modulator 1.41 倍、減衰 0.20s）で F5→A5→C6→E6 を 130ms ずつ + 下支えのパッド | 1,900ms | 23,510 B | 500–2000 が -26.7、2000–6000 が -30.3 |

`se.win` は「勝った」を派手にせず、**4 音のペンタトニック**で明るさだけ出す（音量も -6dB ピークに抑えた）。`se.lose` は同じエンジンで 3 音を下向きにすれば作れる（Phase 1 で追加）。

### 11.4 実測（ffprobe / volumedetect / astats）

> **2026-11-30 追記: この節の数値は「旧試作 `bgm_chill_30s`」のもの。** 聴感で「ノイズが多い」と不合格になり、§11.9 で作り直した。旧試作は廃止。以下の表は比較用に残す（同じ指標で V1/V2/V3 を測った結果は §11.9.4）。

生成コマンドは `python3 modern/tools/audio/make_audio.py`。出力は `modern/cache/audio-proto/`。MP3 は `-c:a libmp3lame -b:a 96k -ac 1 -ar 44100 -write_xing 1`。

| ファイル | duration | SR | ch | bit_rate | サイズ | max_volume | mean_volume | DC offset (astats) |
|---|---|---|---|---|---|---|---|---|
| `bgm_chill_30s.mp3` | 30.000000 | 44100 | 1 | 96,214 | **360,803 B** | **-3.5 dB** | -17.5 dB | -0.000275 |
| `se_play.mp3` | 0.200000 | 44100 | 1 | 125,360 | **3,134 B** | **-6.3 dB** | -21.2 dB | -0.000152 |
| `se_draw.mp3` | 0.450000 | 44100 | 1 | 111,448 | **6,269 B** | **-6.2 dB** | -22.6 dB | +0.000003 |
| `se_win.mp3` | 1.900000 | 44100 | 1 | 98,989 | **23,510 B** | **-6.4 dB** | -19.8 dB | -0.000004 |

- **クリッピング無し**: 4 本とも `max_volume` が 0dB 未満（BGM -3.5dB、効果音 -6.2〜-6.4dB）。astats の Peak level も -3.44 / -6.3 / -6.2 / -6.4 dB。
- **DC オフセット**: 全ファイルで |DC| < 0.0003（約 -70dBFS）。低域に直流成分の偏りは無い。
- 効果音の平均ビットレートが 96k を超えるのは、**0.2 秒ではフレーム境界（26ms）に丸まるため**。ファイルサイズは秒数どおり。
- 参考: WAV（16bit mono 44.1k）は BGM が 2,646,044 B。**配信用は MP3 だけ**（WAV は解析用にのみ残す）。

ループの継ぎ目（`analyze_audio.py` の実測。曲中の隣接サンプル差と比べる）:

| 対象 | seam `\|x[0]-x[N-1]\|` | 曲中の隣接差 p99.9 | 比 |
|---|---|---|---|
| BGM WAV | 0.005005 | 0.032196 | **0.16×** |
| BGM MP3（デコード後） | 0.007050 | 0.030396 | **0.23×** |
| 参考 CC0 チル曲（30s で切っただけ） | 0.018951 | 0.023499 | 0.81× |

継ぎ目の段差が「曲中の普通のサンプル間の動き」より小さいので、ループ点で耳に付くプツッは出ない。**MP3 をデコードしたサンプル数はちょうど 1,323,000**（LAME の gapless 情報でエンコーダ遅延が詰められている。ffmpeg での実測）。ただし**ブラウザの `<audio loop>` が同じように詰めるかは未確認**（U1 は残る）。

帯域配分の比較（`analyze_audio.py` の簡易バンドパス RMS。数値は小さいほど静か）:

| 帯域 | 試作 BGM | CC0 `Chill lofi inspired` | 差 |
|---|---|---|---|
| 20–120 Hz | -30.8 dB | -28.8 dB | -2.0 |
| 120–500 Hz | -23.2 dB | -24.5 dB | +1.3 |
| 500–2000 Hz | -26.7 dB | -26.6 dB | -0.1 |
| 2000–6000 Hz | -40.3 dB | -41.7 dB | +1.4 |
| 6000–16000 Hz | -59.9 dB | -61.1 dB | +1.2 |

「チルいローファイの市販／CC0 曲」と同じ帯域バランスに **±2.0dB 以内**で入っている。ピーク -3dB / RMS -17.3dB / クレストファクタ 13.9dB（参考曲は 17.8dB。参考曲のほうがトランジェントが立つ＝ドラムが前に出ている。試作は BGM なので抑えめに振った）。

### 11.5 再生成手順

> **2026-11-30 追記: 既定の出力は V1/V2/V3 の 3 案に変わった（§11.9）。** ファイル名は `bgm_V1clean_30s` / `bgm_V2softlofi_30s` / `bgm_V3ambient_30s`。旧 `bgm_chill_30s` はもう生成されない（手元に残っているものは廃止済みの試作）。

```bash
# 生成（WAV + MP3 ×3 案 + 効果音）。既定の出力先は modern/cache/audio-proto/
python3 modern/tools/audio/make_audio.py

# WAV だけ（継ぎ目解析用）
python3 modern/tools/audio/make_audio.py --wav-only

# 客観指標（ノイズフロア・平坦度・高域・重心・継ぎ目・ピーク。9 項目の合否も出す）
python3 modern/tools/audio/measure.py modern/cache/audio-proto/bgm_V1clean_30s.mp3

# 帯域配分と継ぎ目だけを見る旧ツール（比較用に残す）
python3 modern/tools/audio/analyze_audio.py modern/cache/audio-proto/bgm_V1clean_30s.wav
```

- 出力は **`modern/cache/audio-proto/`。`.gitignore` の `cache/` で追跡外**（`git check-ignore -v` で確認済み）。**リポジトリに音声を入れない**。
- スクリプトは `modern/tools/audio/` に置いた（音声ではなくコードなので追跡してよい）。乱数は固定シードで、**同じ入力からは同じバイト列**が出る（`md5sum` で確認済み）。
- アプリに載せるときは、`bgm_chill_30s.mp3` → `public/bgm/battle.mp3`、`se_play/se_draw/se_win` → `public/sfx/{play,draw,win}.mp3` にリネームする（§1.1 の音 ID と揃える）。
- 効果音を増やすときは `render_*()` を 1 つ足すだけ。**全部が同じシンセ関数を使うので、22 種のアビリティ音のトーンが揃う**。

### 11.6 試作で分かったこと（実装前に潰せたこと）

- **楽器 1 つが無音のまま「帯域が合っている」と判定できた。** 最初の実装は `add_ep`（エレピ）の早期終了判定が `t=0`（包絡値 0）で発火し、エレピと旋律が**丸ごと無音**でレンダリングされていた。全体のピーク・RMS・帯域配分は「ベース + ドラム + ヒス」だけでそれらしく出るため、数値を見る限り合格に見えた。周波数（Goertzel）でベースを確認して初めて気づいた。
  → **対策**: 生成スクリプトに「RMS が -40dBFS 未満なら異常終了」のガードを入れた。楽器を足すときは**楽器ごとの RMS** を測る。
- **30 秒ループは単調になりうる**。8 小節で進行が 1 周するので、5 分聴くと 10 回同じ所へ戻る。対戦 1 試合が数分なら許容範囲だが、ロビーで待たせる時間が長いと気づかれる（U9）。
- **`<audio loop>` の継ぎ目は素材側では解決しない**。素材は 1,323,000 サンプルで継ぎ目も 0.16× だが、ブラウザの MP3 デコードが gapless を尊重しないと 26ms の無音が入る（U1 の実機確認が依然必要）。

### 11.7 未決定事項の更新

- **U3（効果音のトーン）→ 決定**。「アコースティック / 柔らかい木質・ベル・空気感」を手続き生成で作る（D11）。8bit（sfxr）は採らない — 方向性がチルから外れる。
- **U1（BGM の再生方式）→ 保留のまま、根拠が 1 つ増えた**。MP3 は gapless 情報付きでデコード長がちょうど 30.000 秒。残るのはブラウザ実機の `<audio loop>` 検証。
- **U6（総容量）→ 見積もりを下方修正**。BGM を 30 秒にすると Phase 1 は **約 0.42MB**（BGM 0.353 + SFX 約 0.07）。§5.4 / §6 の 1.1MB は「90 秒 BGM」前提だった。
- **新規 U9**: 30 秒ループ 1 曲をロビー・待機室・対戦で共用するか、画面ごとに曲を分けるか（Phase 2。分けるなら 2 曲目を同じスクリプトで作る）。

### 11.8 B 案の実在候補（差し替え用に残す）

> **2026-11-30 追記: この表は第 1 回の確認分。** 現在の候補（1 ファイルずつライセンス根拠を確認し、`cc0/` にダウンロードして 30 秒プレビューまで作ったもの）は **§11.9.6**。下表のうち「個別ページ未確認」のものは候補にしない。

2026-11-30 に実ページを取得して確認した。**ダウンロードは `cache/` に落とし、リポジトリには入れない**。

| 曲名 | ページ | ライセンス | 実測（`ffprobe`） |
|---|---|---|---|
| Chill lofi inspired [loop edit] | <https://opengameart.org/content/chill-lofi-inspired-loop-edit> | **CC0**（ページにバッジ、作者 qubodup） | `chilllofir-loop.ogg` / Vorbis / 44100Hz / 2ch / **97.216s** / 2,360,833 B / 194kbps |
| Japanese Lofi HipHop Track | <https://opengameart.org/content/japanese-lofi-hiphop-track> | **CC0**（ページにバッジ） | `gods_notebook_-_main_theme.mp3` / MP3 / 44100Hz / 2ch / **150.322s** / 3,443,284 B / 183kbps |
| Lo-Fi and Chill (Collection) | <https://opengameart.org/content/lo-fi-and-chill-collection> | **CC0** | 複数曲（`01_holiznacc0_-_first_snow.mp3` ほか）。曲ごとに尺を測る |
| A Chill Fever (Loopable) | <https://opengameart.org/content/a-chill-fever-loopable> | CC0 検索結果に出現（個別ページ未確認） | 未確認 |

- **A 案で作った 30 秒ループの代わりに使う場合**: 97 秒の曲を 96k モノラルに変換すると約 1.1MB。**サイズが 3 倍**になり、ループ長も 97 秒に固定される（テンポは 64BPM に合わせられない）。差し替えるなら「BGM だけ B、効果音は A」の混成が現実的。
- **Freesound は未確認のまま**。CC0 フィルタ付き検索 URL は 200 を返すが、**ファイル個別のライセンス確認をしていない**ので、採用候補には格上げしない。
- CC BY / BY-SA の曲（Incompetech 等）は引き続き**使わない**（§4.3）。

---

### 11.9 第二試作（2026-11-30）: 「ノイズが多い」の原因と V1 / V2 / V3

旧試作 `bgm_chill_30s.mp3` は、ピーク -3.0 dBFS・継ぎ目 0.16×・帯域が参照曲 ±2.0 dB という**数値は合格**だったのに、聴感で「ノイズが多く、聞けたものじゃない」と不合格になった。原因を推測で直さず、**層に分けて測ってから**作り直した記録。

#### 11.9.1 受入基準（聴感の下限を数値で担保する）

| # | 項目 | 基準 | 測り方（`modern/tools/audio/measure.py`） |
|---|---|---|---|
| 1 | ノイズフロア | **-55 dBFS 以下** | DC 除去後の最小 200ms 窓 RMS（25ms 刻みで走査） |
| 2 | ヒス | 意図する場合のみ **-45 dBFS 以下** | ヒス層を独立に生成し、その層の RMS を測る |
| 3 | 8kHz 以上のエネルギー | **10% 以下** | Welch 平均パワースペクトルの比 |
| 4 | スペクトル重心 | **2.5kHz 以下** | パワー重み付き平均周波数 |
| 5 | ピーク | **-1 dBFS 以下・クリップ無し** | サンプルピーク／`|x|≥0.999` の個数 |
| 6 | 長さ | **30.000 秒ちょうど** | `ffprobe` |
| 7 | サイズ | 96kbps モノラルで **400KB 以下** | `ffprobe`（30 秒 × 96kbps = 360KB） |
| 8 | ループ継ぎ目 | **0.3× 以下** | `\|x[0]-x[N-1]\|` ÷ 曲中の隣接サンプル差 p99.9 |
| 9 | 再生成 | **md5 一致** | 同じ引数で 2 回生成して突き合わせ |

補助指標として **スペクトル平坦度**（0=純音, 1=白色雑音）と **3kHz 以上のピーク/立ち上がり数** も出す。RMS では見えないクリックやパチパチを拾うため。

#### 11.9.2 旧試作のノイズ源（層別ステムで実測）

旧 `make_audio.py` の楽器関数は `buf` に加算するだけなので、**層ごとのバッファを渡せば同じ乱数順序で層別ステムが取れる**（和＝旧ミックス）。これで「どの処理が耳障りか」を切り分けた。

| 層 | RMS | 実測の要点 |
|---|---|---|
| エレピ | -19.68 dBFS | — |
| パッド | -37.81 dBFS | — |
| ベース | -19.84 dBFS | — |
| ドラム | -27.17 dBFS | **3kHz 以上のピーク -22.25 dBFS**（全層で最大）。ハットは白色雑音の**一次差分**（+6dB/oct）、スネアは生のホワイトノイズ |
| ヒス | **-51.30 dBFS** | スペクトル平坦度 **0.16**（ほぼ白色雑音）、8kHz 以上に 7.94% |
| クラックル | -82.19 dBFS | RMS は無視できるが **3kHz 以上のピーク -42.76 dBFS**、高域の **63.7% が 8kHz 以上**、124 発/30 秒 |
| tanh 飽和 | — | **入力ピーク 1.075（0 dBFS 超）**。THD **9.50%**（440Hz 正弦）／実信号での線形利得換算誤差 **-25.3 dB**（≒5.4%）。誤差は **20–2kHz（キック・ベース）に集中**（-48〜-46 dB） |
| テープワウ | 差信号 -18.04 dBFS | 0.55Hz / 0.3%。音程ではなく**高域の振幅を揺らす**ため、ハットの「シャカシャカ」が呼吸する |

**耳障りだった処理（推定ではなく、上の実測から順位づけ）:**

1. **tanh ソフトクリップ（drive 1.15）** — ミックスのピークが既に 0 dBFS を超えており、低中域が非線形に潰れていた。THD 9.5%、誤差が 20–2kHz に集中＝「硬い・ザラつく」の主因。
2. **ノイズ系パーカッション** — ハット＝白色雑音の一次差分、スネア＝生ノイズ。30 秒で 72 発、3kHz 以上のピークが層の段階で -22 dBFS。
3. **ヒス層** — -51 dBFS のほぼ白色雑音が 30 秒ずっと乗る（平坦度 0.16）。
4. **クラックル** — 1 秒 6 個、高域の 64% が 8kHz 以上。RMS では -82 dBFS に見えるが 1.4ms のインパルスなので耳には「パチパチ」として立つ。

**指標そのものの欠陥も分かった。** 旧試作の「最も静かな 200ms」は **-40.86 dBFS** で、その区間を支配していたのは**ベース（-43.21 dBFS）**だった。つまりこの指標は当時「ノイズ」ではなく「低域の持続」を測っていた。数値が良くても聴感が悪いのは、**測る対象を取り違えていた**ことも一因。そこで V1〜V3 は「楽器が止まる息継ぎ」を入れて、この指標が本来のノイズフロアを指すようにした（§11.9.3）。

#### 11.9.3 作り直し（3 案・性格の違い）

すべて 30.000 秒・96kbps モノラル・ループ可。**ノイズ層（ヒス／クラックル）は独立した層**にして、`--hiss` / `--crackle` で消せるようにした。

| | **V1 clean** | **V2 soft lofi** | **V3 ambient** |
|---|---|---|---|
| 狙い | ヒス無し・歪み無し。素直に聴ける | ローファイの質感をごく薄く | ドラム無し。環境音寄りで一番静か |
| 歪み段 | **リミッターのみ**（利得制御だけ。THD 0%） | tanh **drive 0.6**（THD 2.03%、旧の 9.5% から大幅に低い） | リミッターのみ |
| エレピ | アタック **75ms**・τ=1.55s | アタック 60ms・τ=1.30s | アタック 20ms・τ=2.60s |
| 倍音 | 1/2/3/4 倍音。高次ほど速く減衰（タイン） | 同じ・2 倍音をやや強く | 2 倍音まで |
| パッド | アタック 550ms | 450ms | **1200ms**（全面） |
| ベース | 1.55s 持続、1・3 拍 | 同じ | 2 小節ごとに 1 音だけ |
| ドラム | キック 0.30・ブラシ 0.050・ハット 0.018（**4–8kHz に帯域制限**） | キック 0.27・ブラシ 0.050・ハット 0.011（3.5–7kHz） | **無し** |
| リバーブ | 合成 IR（4 コム+2 オールパス、RT60 1.30s）を送り 0.30 | RT60 1.15s / 0.26 | RT60 2.10s / 0.45 |
| ローパス | 9.0kHz（2 段） | 5.5kHz（2 段） | 8.0kHz（2 段） |
| ヒス | **無し（-∞）** | **-58 dBFS**（基準 -45 を満たす） | 無し |
| クラックル | 無し | 0.6 個/秒・振幅 0.0012 | 無し |
| ワウ | 無し | 0.12%（旧 0.3% の 40%） | 無し |
| 息継ぎ | 終端 0.55 秒 | 終端 0.55 秒 | 終端 1.4 秒 |

息継ぎは、最後の小節でドラムを抜き、全楽器を `DUR-0.55` 秒で止めてリバーブの余韻だけ残す。30 秒ループの語尾として自然で、かつ「最も静かな 200ms」が本当のノイズフロアになる。`--no-breath` で外せる。

#### 11.9.4 実測（9 項目・MP3 を測った値）

`python3 modern/tools/audio/measure.py modern/cache/audio-proto/bgm_V*.mp3`

| # | 項目 | 基準 | **V1 clean** | **V2 soft lofi** | **V3 ambient** |
|---|---|---|---|---|---|
| 1 | ノイズフロア（200ms） | ≤ -55 | **-72.31** ✅ | **-60.38** ✅ | **-74.35** ✅ |
| 2 | ヒス層 | 意図時 ≤ -45 | 無し | **-58**（指定値） ✅ | 無し |
| 3 | 8kHz 以上 | ≤ 10% | **0.00%** ✅ | **0.00%** ✅ | **0.00%** ✅ |
| 4 | スペクトル重心 | ≤ 2.5kHz | **209 Hz** ✅ | **200 Hz** ✅ | **340 Hz** ✅ |
| 5 | ピーク | ≤ -1 dBFS | **-2.08** ✅ | **-3.44** ✅ | **-7.72** ✅ |
| 6 | 長さ | 30.000s | **30.000000** ✅ | **30.000000** ✅ | **30.000000** ✅ |
| 7 | サイズ（96k mono） | ≤ 400KB | **360,803 B** ✅ | **360,803 B** ✅ | **360,803 B** ✅ |
| 8 | ループ継ぎ目 | ≤ 0.3× | **0.016×** ✅ | **0.038×** ✅ | **0.002×** ✅ |
| 9 | 再生成 md5 | 一致 | `854a9016…` ✅ | `f5bfd1bd…` ✅ | `cab1ad6c…` ✅ |

- RMS は V1 -18.51 / V2 -21.36 / V3 -21.45 dBFS。V3 は「一番うるさくない」ので意図的に小さい（ピークも -7.72 dBFS）。
- リミッターの最大ゲイン低減は V1 で 1.57 dB。**正弦波を通した THD は 0.000%**（利得を掛けるだけなので高調波が出ない）。
- 帯域配分（各案の総パワーに対する dB）:

| 帯域 | V1 | V2 | V3 | CC0 `Chill lofi inspired`（参照） |
|---|---|---|---|---|
| 20–120 Hz | -3.8 | -3.3 | -2.9 | -4.2 |
| 120–500 Hz | -2.1 | -2.4 | -6.9 | -2.3 |
| 500–2000 Hz | -14.0 | -13.9 | -4.3 | -12.8 |
| 2000–6000 Hz | -41.8 | -40.2 | -46.0 | -29.3 |
| 6000–16000 Hz | -45.5 | -49.8 | -78.1 | -43.1 |
| 8kHz 以上 | -47.6 | -53.7 | -77.2 | -46.3 |

- **2–6kHz が参照曲より 11〜17 dB 低い。** これは意図した結果で、参照曲の 2–6kHz は**ビニールノイズ・声・シンバル**が担っている。こちらはノイズを消したので、その帯域を埋めるものが無い。埋めたい場合は `--hiss -58` を足すか、CC0 の実曲（§11.9.6）に差し替える。**ノイズを減らす方針と「抜けの良さ」はトレードオフ**である、というのが今回の実測結論。

#### 11.9.5 生成パラメータ（CLI）

```bash
# 3 案すべて + 効果音
python3 modern/tools/audio/make_audio.py

# 1 案だけ
python3 modern/tools/audio/make_audio.py --variants V1 --only bgm

# ノイズ層を止める／戻す（層は独立している）
python3 modern/tools/audio/make_audio.py --variants V2 --hiss 0 --crackle 0 --wow 0

# 歪み段を戻す（0 でリミッター）
python3 modern/tools/audio/make_audio.py --drive 1.15

# 帯域・音量・息継ぎ
python3 modern/tools/audio/make_audio.py --lowpass 7000 --peak -3 --no-breath

# 層別ステム（どの層が大きいかを測る）
python3 modern/tools/audio/make_audio.py --variants V1 --stems /tmp/stems --wav-only
```

| 引数 | 既定（案ごと） | 意味 |
|---|---|---|
| `--hiss <dBFS|off>` | V1/V3 off, V2 -58 | ヒス層のレベル。`off` で完全に無効 |
| `--crackle <個/秒>` | 0（V2 のみ 0.6） | 盤面ノイズ。0 で無効 |
| `--drive <f>` | 0（V1/V3）, 0.6（V2） | 0 でリミッターに置き換え。tanh を使うときだけ指定 |
| `--wow <pct>` | 0（V2 のみ 0.0012） | テープワウの深さ |
| `--lowpass <Hz>` | 9000 / 5500 / 8000 | 高域の上限（2 段） |
| `--peak <dBFS>` | -3.0 | tanh 経路の最終ピーク |
| `--no-breath` | 息継ぎあり | 終端の無音を作らない |

**既定はクリーン側**（ヒス無し・歪み無し）。ローファイの質感は「明示的に足すもの」に変えた。

#### 11.9.6 CC0 の実曲候補（2026-11-30 取得・確認）

手続き生成は 2–6kHz が参照曲より 11〜17 dB 低く、「楽器の実在感」では実曲に届かない。差し替え候補として、**1 ファイルずつライセンスを確認した** CC0 曲を `modern/cache/audio-proto/cc0/` に落とした（`cache/` は追跡外なので**コミットしない**）。

| # | 曲名 | 作者 | ページ（ライセンス根拠） | 長さ | 元ファイル | 30 秒プレビュー | 継ぎ目 | 特徴 |
|---|---|---|---|---|---|---|---|---|
| 1 | **Lofi Hip Hop Loop** | omfgdude | <https://opengameart.org/content/lofi-hip-hop-loop> | 127.9s | `LofiLoop_2.ogg` / Vorbis / 22050Hz / **mono** / 1,430,666 B | `cc0_lofi_hiphop_loop_30s_96k.mp3` 360,803 B | **0.095×** | 中域が一番しっかり（2–6k -19.4）。重心 260Hz。**実曲らしさが最も高い** |
| 2 | **Chill lofi inspired** | omfgdude | <https://opengameart.org/content/chill-lofi-inspired> | 123.2s | `ChillLofiR_0.mp3` / MP3 / 44100Hz / 2ch / 2,717,205 B | `cc0_chill_lofi_inspired_30s_96k.mp3` 360,803 B | 0.287× | 帯域が参照曲に一番近い（2–6k -29.3）。継ぎ目はクロスフェード前提 |
| 3 | **Chill (Loopable)** | Pro Sensory | <https://opengameart.org/content/chill-loopable> | 67.2s | `chillloopable_0.mp3` / MP3 / 44100Hz / 2ch / 1,612,542 B | `cc0_chill_loopable_30s_96k.mp3` 360,803 B | **0.005×** | 名前どおりループ向き。ただし重心 96Hz・120–500Hz が -14.5 dB で**低域に寄り、こもる** |

- **ライセンス根拠**: 各ページの `License(s):` 欄が **CC0** で、<https://creativecommons.org/publicdomain/zero/1.0/> へリンクしている（2026-11-30 に HTML を取得して確認）。表示義務なし・商用可・改変可。
- **プレビューの作り方**: 元ファイルの 30 秒を切り出し、先頭 80ms を「本来の続き（31 秒目以降）」とクロスフェードして継ぎ目を消した。継ぎ目は**クロスフェード後**の値。切り出し位置は #1 が 8.0s、#2 が 20.0s、#3 が 0.0s。
- **除外した候補**: `Background Music (LOOP)`（Pro Sensory、CC0）は 96.0s だが **ピーク -0.00 dBFS で既にクリップ**しており、3kHz 以上の立ち上がりが 9.3 個/秒と最も密。`Menu Chill Music`（etrock、CC0）は 17.5 秒で 30 秒ループに足りない。
- **Kenney は候補にならない**: `music-jingles` は CC0（<https://kenney.nl/assets/music-jingles>、2026-11-30 に HTTP 200 と "CC0 licensed!" を確認）だが、85 本すべて 0.3〜1.8 秒のジングルで、30〜60 秒のチル曲が無い。
- **Freesound は今回も候補外**: ダウンロードにアカウント（API キー）が要り、この環境では**1 ファイルずつのライセンス確認と取得ができない**。「確認できないものは候補にしない」の規則どおり外した。

#### 11.9.7 推奨

1. **既定は V1 clean。** ノイズの原因（歪み・ノイズ系パーカッション・ヒス・クラックル）を全部外した版で、数値も 9 項目すべて合格。まずこれを聴いて判断してほしい。
2. **「静かすぎる／暗い」と感じたら V3 ambient。** ドラムが無く、ピーク -7.72 dBFS で一番うるさくない。BGM を既定オフにしている現仕様（§4）とは相性が良い。
3. **「やっぱりローファイの質感が欲しい」なら V2、ただし我先に足すのはヒスではなく帯域。** ヒスは -58 dBFS まで。質感より「太さ」が足りないなら `--lowpass 7000` で少し開ける方が耳に優しい。
4. **「実曲の方が良い」なら #1 `Lofi Hip Hop Loop`。** 中域がしっかりしていて継ぎ目も 0.095×。ただし**他人の曲**なので、テンポ・長さ・雰囲気は固定。差し替えるなら「BGM だけ CC0、効果音は手続き生成」の混成にする（効果音まで実曲サンプルにすると音のトーンが揃わない）。

**未解決**: 自分は音を聴けないので、9 項目は「耳障りさの下限」を担保するだけで、**最終判定は本人の試聴**。V1/V2/V3 と CC0 3 曲はすべて `modern/cache/audio-proto/` に置いてある。

### 11.10 第三試作（2026-11-30）: ポップ案 P1 / P2 / P3

V1/V2/V3 は「チル寄りジャズ（64BPM・Fmaj7系）で落ち着きすぎ。**もうちょっとポップさがほしい**」と評価された。狙いは**明るい・前向き・テンポ感**で、前回のノイズ（歪み・ノイズ系パーカッション・ヒス・クラックル）は戻さない。数値の下限は「耳障りさの足切り」なので、§11.9.1 の基準を緩めたのは 8kHz 以上（10→15%）と重心（2.5→3.5kHz）の 2 項目だけ。

#### 11.10.1 30 秒ループとテンポの制約（実測から決めた）

30.000 秒・4/4・4 小節進行（I–V–vi–IV）を**小節に割り切る**には `BPM = 32 × k` しかない（64 / 96 / 128）。この制約を無視すると継ぎ目が小節の途中に落ち、和音がループ頭と食い違う。

- **P2 だけ 84 → 88BPM に変えた**（+4.8%）。84BPM は 30 秒で **10.5 小節**になり、継ぎ目が 11 小節目の 3 拍目に落ちる。88BPM なら 11 小節ちょうど。テンポの性格（チルとポップの中間）は保てる。
- 端数の小節は `tail` で埋める。**11 小節 = I–V–vi–IV を 2 周 + C–G–Am**（vi 終わり → ループ頭 I は相対長短で自然）、**13 小節 = 3 周 + G**（V 終わり → I 頭は完全終止）。
- 生成側は `tempo_grid()` が割り切れない BPM を `ValueError` で弾く（黙って半端な継ぎ目を作らない）。

| 案 | BPM | 小節 | コード構成 |
|---|---|---|---|
| P1 bright | 96 | 12 | C–G–Am–F × 3 |
| P2 chill pop | **88**（指定 84 から変更） | 11 | C–G–Am–F × 2 + C–G–Am |
| P3 upbeat | 104 | 13 | C–G–Am–F × 3 + G |

#### 11.10.2 3 案の作り分け

| | **P1 bright** | **P2 chill pop** | **P3 upbeat** |
|---|---|---|---|
| 狙い | 一番ポップ。4 つ打ち＋明るいアルペジオ | チルとポップの中間。クラップ控えめ・ベル旋律 | 軽快。8 分ハットと動くベースでゲームのテンポに合う |
| テンポ | 96BPM・12 小節 | 88BPM・11 小節 | 104BPM・13 小節 |
| コード | I–V–vi–IV（C–G–Am–F）、三和音のみ | 同 | 同（末尾 1 小節だけ V） |
| アルペジオ | 8 分・上昇形 `0,1,2,3,2,1,2,1`・amp 0.220 | 8 分・`0,1,2,1,0,1,2,3`・0.200 | 8 分・`0,2,1,2,3,2,1,2`・0.210 |
| 旋律 | マリンバ 6 音・0.130 | ベル 5 音・0.120 | マリンバ 10 音・0.120 |
| キック | **4 つ打ち**（0/4/8/12）・0.200 | 1・3 拍のみ（0/8）・0.170 | 4 つ打ち・0.190 |
| クラップ | 2・4 拍・0.100 | 2・4 拍・0.060 | 2・4 拍・0.090 |
| ハット | 8 分・0.055（5.5–9.5kHz） | 8 分・0.035（4.5–8kHz） | 8 分・0.062（6–10kHz） |
| ベース | 8 分 `0,–,0,+12,0,–,0,+12`・0.145 | 8 分 `0,–,0,+12,…`・0.140 | 8 分 `0,+12,0,+7,0,+12,0,+12`・0.150 |
| パッド | 薄く 0.026 | 0.032 | 0.024 |
| リバーブ | RT60 1.00 / wet **0.20** | 1.10 / **0.22** | 0.95 / **0.18** |
| ローパス | 13kHz（2 段） | 12kHz | **14kHz** |
| 歪み | 無し（リミッターのみ） | 無し | 無し |
| ヒス / クラックル | 無し / 無し | 無し / 無し | 無し / 無し |

新しく足した楽器関数は 3 つ。**プラック**（`add_pluck`: アタック 5ms の raised-cosine、高次倍音ほど速く減衰）、**マリンバ**（`add_marimba`: 基音＋4 倍音＋弱い 10 倍音）、**クラップ**（`add_clap`: 1 次 HP/LP を 2 段通した 1.2–3.6kHz の帯域ノイズに、11ms 間隔の 3 連バーストと指数減衰を掛ける。生の白色雑音は鳴らさない）。ベースとキック・ハットは V1 と同じ関数をパラメータ違いで使う。

#### 11.10.3 実測（9 項目・MP3 を測った値）

`python3 modern/tools/audio/measure.py modern/cache/audio-proto/bgm_P*.mp3`

| # | 項目 | 基準 | **P1 bright** | **P2 chill pop** | **P3 upbeat** |
|---|---|---|---|---|---|
| 1 | ノイズフロア（200ms） | ≤ -55 | **-84.42** ✅ | **-87.64** ✅ | **-78.79** ✅ |
| 2 | ヒス | 入れない（0） | 無し ✅ | 無し ✅ | 無し ✅ |
| 3 | 8kHz 以上のエネルギー | ≤ 15% | **0.00%** ✅ | **0.00%** ✅ | **0.00%** ✅ |
| 4 | スペクトル重心 | ≤ 3.5kHz | **233 Hz** ✅ | **233 Hz** ✅ | **226 Hz** ✅ |
| 5 | ピーク | ≤ -1 dBFS・クリップ無し | **-2.08**（clips 0） ✅ | **-4.36**（0） ✅ | **-2.80**（0） ✅ |
| 6 | 長さ | 30.000s | **30.000000** ✅ | **30.000000** ✅ | **30.000000** ✅ |
| 7 | サイズ（96k mono） | ≤ 400KB | **360,803 B**（96.2kbps） ✅ | **360,803 B** ✅ | **360,803 B** ✅ |
| 8 | ループ継ぎ目 | ≤ 0.3× | **0.006×** ✅ | **0.108×** ✅ | **0.088×** ✅ |
| 9 | 再生成 md5 | 一致 | `6baa55ea…` ✅ | `fef95a6f…` ✅ | `ed9c768b…` ✅ |

- RMS は P1 -18.45 / P2 -19.45 / P3 -18.45 dBFS。`volumedetect` の max は -2.1 / -4.4 / -2.8 dB。
- **歪み**: 3 案とも `drive=0` でリミッターのみ。同じリミッターに 440Hz 正弦を通した実測 THD は **0.000%**（入力ピーク 1.2・ゲイン低減 3.31dB でも 0.000%）。V2 が使っている tanh(drive 0.6) は 1.436% なので、そこは通していない。
- 層別 RMS（P1）: キー（アルペジオ＋旋律）-24.17 / ベース -22.24 / ドラム -26.65 / パッド -41.63 dBFS。最初の実装はキーが -30.34 でベースより 10dB 下に沈み、アルペジオが聴こえない構成だったので、キーとハット・クラップを上げ、ベースとキックを下げて振り直した。
- 和音の実在確認（Goertzel）: P1 の C4/E4/G4/C5 は半音上の探査音より **+22.9 / +35.5 / +45.2 / +23.1 dB**。設計した三和音が入っている。
- 帯域配分（各案の総パワーに対する dB）:

| 帯域 | **P1** | **P2** | **P3** | V1（前回） | CC0 `Chill lofi inspired` |
|---|---|---|---|---|---|
| 20–120 Hz | -2.8 | -3.3 | -2.8 | -3.8 | -4.2 |
| 120–500 Hz | -3.9 | -3.3 | -3.8 | -2.1 | -2.3 |
| 500–2000 Hz | -9.6 | -9.8 | -9.8 | -14.0 | -12.8 |
| 2000–6000 Hz | **-33.3** | **-35.9** | **-32.2** | -41.8 | -29.3 |
| 6000–16000 Hz | -42.7 | -47.3 | -41.7 | -45.5 | -43.1 |
| 8kHz 以上 | -44.3 | -49.1 | -43.1 | -47.6 | -46.3 |

#### 11.10.4 前回（V1 / V3）との差分

| 項目 | V1 clean | V3 ambient | **P1** | **P2** | **P3** |
|---|---|---|---|---|---|
| BPM | 64 | 64 | **96** | **88** | **104** |
| コード | Fmaj7–Am7–Dm7–Gm7 | 同 | I–V–vi–IV | 同 | 同 |
| スペクトル重心 | 209 Hz | 340 Hz | **233 Hz** | **233 Hz** | **226 Hz** |
| 8kHz 以上の比率 | 0.00% | 0.00% | **0.00%** | **0.00%** | **0.00%** |
| 2–6kHz の帯域 | -41.8 dB | -46.0 dB | **-33.3 dB** | **-35.9 dB** | **-32.2 dB** |
| ピーク | -2.08 | -7.72 | -2.08 | -4.36 | -2.80 |
| 継ぎ目 | 0.016× | 0.002× | 0.006× | 0.108× | 0.088× |

**重心はほぼ動いていない（209→226–233Hz）**が、明るさの実体は **2–6kHz が +8.5〜+13.8dB 上がったこと**。重心という 1 つの数字だけを見ると「変わっていない」と誤読するので、帯域で見る。8kHz 以上が 0.00% のままなのは、ハットが 5.5〜9.5kHz にあり、低域のパワーに対して比率が丸めで 0 になるため（絶対値は 8k+ が -44dB で、V1 の -47.6dB より 3.3dB 大きい）。

#### 11.10.5 生成コマンド

```bash
# ポップ 3 案だけ
python3 modern/tools/audio/make_audio.py --variants P1,P2,P3 --only bgm

# 1 案だけ（試聴用に短く回す）
python3 modern/tools/audio/make_audio.py --variants P1 --only bgm

# 層別ステム（どの層が大きいかを測る）
python3 modern/tools/audio/make_audio.py --variants P1 --stems /tmp/stems --wav-only
```

`VARIANTS` の P1〜P3 が持つ固有キー: `bpm` / `prog` / `tail` / `arp_amp` / `arp_pattern` / `pluck_att` / `pluck_tau` / `mel_inst` / `mel_amp` / `mel_att` / `mel_tau` / `melody` / `bass_pattern` / `bass_gate` / `kick_steps` / `clap` / `hat` / `hat_band`。既存 V1〜V3 は `bpm=64.0` / `prog="chill"` を持つだけで、**出力は変えていない**（再生成 md5 が `854a9016…` / `f5bfd1bd…` / `cab1ad6c…` で一致）。

#### 11.10.6 推奨

1. **P1 bright を推す。** 96BPM・4 つ打ち・明るいアルペジオ・マリンバで、3 案で一番「ポップ」。基準 9 項目もすべて合格で、継ぎ目 0.006×。
2. **ゲームのテンポに合わせたいなら P3 upbeat。** 104BPM・8 分ハット・動くベース。ピーク -2.80 dBFS で P1 より少し軽い。
3. **「まだチル寄りがいい」なら P2 chill pop。** 88BPM・クラップ控えめ・ベル旋律。3 案で一番静か（RMS -19.45）。
4. 判断は試聴で。数値は下限の担保までで、**どれが好みかは聴いて決めてほしい**。

**未解決**: 84BPM 指定は 30.000 秒で小節に割り切れないため 88BPM にした（§11.10.1）。84 に戻すなら、ループ長を 28.571 秒（10 小節）にするか、継ぎ目が小節の途中に落ちることを受け入れるかの二択になる。

---

## 12. BGM の採用決定（P3 upbeat）と Phase 1 実装手順

### 12.1 決定

| 項目 | 内容 |
|---|---|
| 採用 | **P3 upbeat（104BPM）** |
| 決定日 | 2026-11-30（ユーザー試聴） |
| 理由 | テンポがあり、対戦のテンポに合う。チル寄りの V1〜V3 は落ち着きすぎる |
| 保留 | V1〜V3（チル系）、P1 / P2 は**候補として残す**（差し替え可能な形で実装する） |
| 正式ファイル | `bgm_P3upbeat_30s.mp3`（30.000 秒 / 352KB / ピーク -2.8dB 実測） |

音量の微調整は Phase 1 の実機確認で行う（現時点のピーク -2.8dB は 96kbps モノラルの MP3 として妥当。ラウドネスを上げるより BGM 初期音量 0 のまま、ユーザーが上げたときに歪まないことを優先）。

### 12.2 触るファイル（Phase 1・実装はまだしない）

| ファイル | 役割 |
|---|---|
| `app/audio/audioCue.ts`（新規） | `deriveAudioCues(prev, next, viewerId)` 純粋関数。状態差分 → 鳴らす音の id 配列 |
| `app/audio/audioCue.test.ts`（新規） | 上のユニットテスト（DOM 不要） |
| `app/audio/audioSettings.ts`（新規） | 音量（SFX/BGM）と ON/OFF。`localStorage: numeris.audio.v1` |
| `app/audio/AudioPort.ts`（新規） | 再生の抽象（`play(id)` / `setBgm` / `unlock`）。テストではスパイ実装に差し替え |
| `app/audio/engine.ts`（新規） | `AudioContext` 1 個、`decodeAudioData`、`<audio loop>` を `createMediaElementSource` で合流、ダッキング |
| `app/hooks/useGameAudio.ts`（新規） | ゲーム画面で `deriveAudioCues` の結果を `AudioPort` に流す |
| `routes/game.$roomID/route.tsx` | `useGameAudio` の呼び出し（1 行）＋ BGM 開始/停止 |
| `routes/rooms.$roomID/route.tsx` | 待機室で SFX を先読み（D9） |
| `docs/audio-credits.md` | 「自作（`tools/audio/make_audio.py`）」1 行 |

**触らない**: `wrangler.jsonc`、`package.json` の依存追加（Web Audio のみで完結）。

### 12.3 音源の置き場所

```
public/bgm/p3-upbeat-30s.mp3      ← 正式版（P3）
public/bgm/                       ← 将来の差し替え候補（V1〜V3 / P1 / P2）はここに置かない
public/sfx/se.draw.mp3
public/sfx/se.play.mp3
public/sfx/se.deal.mp3
public/sfx/se.ability.mp3
public/sfx/se.win.mp3
public/sfx/se.lose.mp3
public/sfx/se.error.mp3
public/sfx/ability/<abilityName>.mp3   ← Phase 2（22 種）
```

命名は `illust/` と揃える（`<abilityName>.png` と同じ規則）。`<audio preload>` を SSR HTML に置かない（D9）。

### 12.4 初期音量

- **SFX 0.6 / BGM 0（オフ）を維持**（D4）。BGM は自動再生ポリシーにも有利
- ユーザーが BGM を上げたときのみ `<audio>` を `play()` する
- ダッキング: `se.win` / `se.lose` の間だけ BGM を -6dB（`GainNode` の `linearRampToValueAtTime` 200ms）

### 12.5 自動再生ポリシー

1. 初回のユーザー操作（クリック / タップ / キー）で `AudioContext.resume()` と `unlock()` を 1 回だけ実行（`{ once: true }`）
2. 以後は `state === "running"` を確認してから再生。`suspended` なら操作時に再試行
3. BGM は「ユーザーが BGM を ON にした操作」と同じハンドラ内で `play()`（プロミス拒否は握りつぶさずログ）
4. iOS Safari: `webkitAudioContext` フォールバックは不要（2026 時点で `AudioContext` あり）。`MediaElementAudioSourceNode` が失敗したら AudioBuffer 方式へ切替（U1）

### 12.6 `prefers-reduced-motion` と「音を控える」設定の関係

- **別物として扱う**。`prefers-reduced-motion` はアニメーションだけを止める（既存実装）。音は止めない
- 音の抑制は独立した設定 `numeris.audio.v1` の `sfx: boolean` / `bgm: boolean` で行う
- 将来 `prefers-reduced-motion: reduce` のときに「音も控える」提案をするなら、**既定は変えず**、初回にトグルを出す（勝手にミュートしない）

### 12.7 テスト方法

| 層 | 方法 |
|---|---|
| 判定ロジック | `deriveAudioCues(prev, next, viewerId)` の単体テスト。引いた / 出した / 変わった / 勝敗 / エラー / 自分の手番開始 の 6 系統 |
| 再生 | `AudioPort` のスパイ実装（`calls: [{ id, at }]`）に差し替え、React をレンダリングせずフックの引数だけで検証できる形にする |
| 観測 | 開発時のみ `data-audio-cue` 属性と `window.__audioLog`（D8）。本番では無効 |
| 手動 | 実機チェックリスト（§7.6）。iOS は実機必須 |

### 12.8 受け入れ条件（Phase 1）

1. 待機室 → 対戦開始で **BGM が鳴らない**（BGM 初期値 0）
2. 設定で BGM を ON にすると、**同じ操作の中で**鳴り始める（自動再生エラーが出ない）
3. カードを引く / 出す / 効果発動 / 勝ち / 負け / エラー の 6 種で、**それぞれ対応する SE が 1 回だけ**鳴る（重複なし）
4. 相手の操作では**自分の SE は鳴らない**（`viewerId` で判定）
5. `deriveAudioCues` の単体テストが全通過（6 系統）
6. `AudioPort` スパイで「鳴らす順序」が検証できる
7. 設定が `localStorage` に保存され、リロードで復元される
8. 待機室で SFX を先読みし、対戦開始後に **0 fetch**（DevTools で確認）
9. `typecheck` / `test`（既存 125 件＋新規）/ `build` が通る

### 12.9 リスク

| リスク | 内容 | 対策 |
|---|---|---|
| iOS Safari | 初回操作以外での `AudioContext.resume()` が拒否される。`<audio>` + `MediaElementAudioSource` の組合せで無音になる報告がある | 解錠を 1 箇所に集約、失敗時は AudioBuffer 方式へ切替（U1）、実機で必ず確認 |
| ループ継ぎ目 | 30 秒ループの境界でプツッと鳴る。MP3 はフレーム境界の都合で無音ギャップが出ることがある | 生成側で末尾を先頭にクロスフェード済み。`<audio loop>` で継ぎ目が出たら `loopStart/loopEnd` 付き AudioBuffer へ |
| 容量 | BGM 1 本 352KB + SE 7 本 ≈ 0.42MB（実測ベース）。Phase 2 で 22 音を足すと +数百KB | 96kbps モノラル維持。Phase 2 は必要になった音だけ追加 |
| 二重再生 | Realtime 再検証で同じ状態が 2 回届くと SE が重なる | `deriveAudioCues` は**状態差分**で判定し、同一状態では空配列を返す（テスト 3 で担保） |
| 音量差 | 曲間・SE 間のラウドネス差で急に大きく聞こえる | 生成時にピーク -2.8dB へ正規化済み。ミックスバスに軽いコンプレッサ（任意） |

### 12.10 想定工数（Phase 1）

| 作業 | 見積り |
|---|---|
| `audioCue.ts` + テスト（6 系統） | 1.5 時間 |
| `audioSettings.ts` + テスト | 0.5 時間 |
| `AudioPort` + スパイ + `engine.ts`（解錠・decode・BGM 合流・ダッキング） | 2.5 時間 |
| フック + 2 ルートへの配線 + 先読み | 1.0 時間 |
| SE 8 本の生成・確認（`make_audio.py`） | 1.0 時間 |
| 実機チェック（iOS 含む）と調整 | 1.5 時間 |
| **合計** | **約 8 時間（1〜1.5 日）** |

---

## 13. Phase 1 の効果音（実測値・2026-11-30）

`modern/tools/audio/make_sfx.py` で生成した 7 本。ノイズ層・tanh を使わない加算合成、
立ち上がり 5ms・終わり 20ms のフェード、44.1kHz モノラル MP3 96kbps。
乱数を使わないため再生成すると md5 が一致する（実測で確認）。

| id | 長さ (s) | ピーク (dBFS) | サイズ (bytes) | 用途 |
|---|---|---|---|---|
| `se.deal` | 0.150 | -10.0 | 2,527 | 配布。耳に残らない 2 連の短いブリップ |
| `se.draw` | 0.200 | -6.5 | 3,154 | 引く。520→1180Hz の上昇スイープ |
| `se.play` | 0.250 | -6.5 | 3,781 | 出す。150/300/920Hz の低い「トン」＋芯 |
| `se.ability` | 0.600 | -6.5 | 7,856 | 能力発動。C 長三和音＋きらめき |
| `se.win` | 1.900 | -6.5 | 23,530 | 勝利。C5-E5-G5-C6 の上昇アルペジオ＋余韻 |
| `se.lose` | 1.500 | -6.5 | 18,828 | 敗北。A4-F4-D4 の下降（短三和音） |
| `se.error` | 0.300 | -10.2 | 4,408 | 不可操作。三角波の低いブザー 2 発 |

配置: `apps/client/public/sfx/se.<id>.mp3` / BGM は `apps/client/public/bgm/p3-upbeat-30s.mp3`
（30.000 秒 / 352KB / ピーク -2.8dB）。生成物はコミット対象。合計 **約 415KB**（BGM 352KB + SE 63KB）。

再生成:

```bash
python3 modern/tools/audio/make_sfx.py                  # → apps/client/public/sfx/
python3 modern/tools/audio/make_audio.py --variants P3 --only bgm   # → cache/audio-proto/bgm_P3upbeat_30s.mp3
cp modern/cache/audio-proto/bgm_P3upbeat_30s.mp3 modern/apps/client/public/bgm/p3-upbeat-30s.mp3
```

`make_audio.py` の既定出力は `cache/audio-proto/` のまま（試作の置き場として維持）。
`public/` へ直接出すのは `make_sfx.py`（`--out` で変更可）。BGM は試作から
コピーする 2 段構えにした（採用済みファイルを同一手順で再現できることを優先）。

---

## 14. 既定オンの実装メモ（2026-11-30）

- `AUDIO_DEFAULTS.bgm = AUDIO_BGM_ON_LEVEL = 0.3`。トグルは `0.3 ⇄ 0`
- 既定オンでも**自動再生ポリシー**のため、音が出るのは最初のクリック / キー入力の後
- `AudioPort.unlock()` は「操作のたびに呼べる」契約にした。`AudioContext` が
  `running` なら即返し、`suspended` なら `resume()` を再試行する（1 回で諦めない）
- `AudioProvider` のジェスチャ購読は `{ once: true }` を外した。成功後の呼び出しは
  engine 側で無害に戻る
- BGM の開始（`setBgm(true)`）は Provider の 1 箇所だけで、画面遷移では呼ばない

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
