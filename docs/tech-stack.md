# 技術スタックと選定理由

## 1. プロダクトの概要

Numeris は、5〜10人程度で遊ぶオンラインカードゲームです。相手がカードを出したとき、同じ部屋のプレイヤーが手動でページを更新せずに対戦の続きを確認できることを重視しています。

[旧版](../legacy/package.json)は Create React App・React Router v6・Firebase で、[現行版](../modern/apps/client/package.json)とはビルド方法もデータアクセスも異なる。

## 2. 技術選定の方針

### AI を活用した開発と保守

AI に変更を依頼するとき、どのファイルを参照し、どこまで変更すればよいかが分かる構成を目指します。例えばカードの表示と特殊能力の処理を分けておくと、見た目の修正が対戦ルールに影響していないかを確認しやすくなります。生成コードと既存の型の食い違いは型検査で、ルールどおりの挙動はテストで確認します。

### 運用コスト

旧版で利用していた Firebase の構成を続けるには課金が必要になったため、構成を見直しました。現在の目標は無料枠内での運用です。利用人数に加え、対戦ごとの通信量とデータベースへの問い合わせ回数も考慮します。

### リアルタイム性

相手の操作を速やかに反映しつつ、何も起きていないときの通信を抑えます。対戦イベントの変更を部屋ごとに購読し、通知をきっかけに最新の情報を読み直す設計です。

## 3. 技術スタック一覧

| 分類 | 技術 | 選定理由 |
| --- | --- | --- |
| 言語 | TypeScript | AI が生成したコードの型の不整合を実行前に検出する |
| UI | React | 画面を責務ごとに分け、AI に依頼する変更範囲を絞る |
| フレームワーク | React Router v7 | デッキの表示と保存を同じルートで管理する |
| ORM | Drizzle ORM | TypeScript のテーブル定義から列名や取得結果の型を確認する |
| データベース | PostgreSQL | プレイヤー、部屋、対戦イベントを関連付ける |
| バックエンド基盤 | Supabase | PostgreSQL と変更通知を同じサービスで扱う |
| リアルタイム通信 | Supabase Realtime | 同じ部屋の対戦イベントの変更を受け取る |
| 実行環境 | Cloudflare Workers | 常駐サーバーを自分で管理せずに画面生成と更新処理を実行する |
| 状態管理 | Zustand | 複数の画面からトースト通知を表示する |
| スタイル | Tailwind CSS | コンポーネントごとに余白や配色を確認する |
| ビルド | Vite | React Router、Workers、Tailwind CSS の設定をまとめる |

個々の採用経緯が未確認の項目は、現行実装が要件にどう役立つかを示しています。以下の代替技術との比較は実装後に行いました。

## 4. 各技術の選定理由

### TypeScript

TypeScript を選んだ理由は、AI が生成したコードの型の不整合を実行前に検出できることです。例えば、プレイヤー情報のプロパティ名を変更した際、生成された画面コードに古い名前が残っていれば型検査で見つけられます。

[対戦ルート](../modern/apps/client/app/routes/game.$roomID/route.tsx)では loader の戻り値を LoaderData として表し、[ドメイン型](../modern/apps/client/app/domain/types.ts)で DB 操作の型を共有する。JavaScript だけの場合と比べ、プロパティの変更がどの呼び出しを壊すかを実行前に追いやすい。型は変換時に消えるので、フォームや外部通知の値は実行時に確認する必要がある。

### React

[デッキ画面](../modern/apps/client/app/routes/decks/route.tsx)と[カード表示](../modern/apps/client/app/routes/decks/components/CardContent.tsx)を分けています。カードの表示を変えたいときは、まず CardContent とその呼び出し元を AI に示せます。階層が深すぎるとデータの流れを追いにくくなるため、部品を分ける基準は役割が違うかどうかです。

React は状態から表示を組み立て、購読の開始と解除には effect を使う。Vue のリアクティブな参照とライフサイクルでも同じ管理ができる。置換する場合は JSX に加えルートとフックの移植が必要になる。

### React Router v7

[Workers の入口](../modern/apps/client/workers/app.ts)からルートへリクエストを渡す。[SSR が有効](../modern/apps/client/react-router.config.ts)で、[デッキ画面](../modern/apps/client/app/routes/decks/route.tsx)では loader が読み取り、action が更新を担当する。初回の HTML 生成と操作後のデータ取得をルート単位で追える。処理が増えると画面ファイルが大きくなるため、複数画面に共通の処理は [GameService](../modern/apps/client/app/domain/GameService.ts) などへ分ける。

Next.js でも SSR は可能。App Router はファイル配置でルートを定め、Server Components と操作を担う Client Components の境界を設計する。移行時の具体的な検証点は、初期データの受け渡し、更新後の再取得、ブラウザでの購読、Workers 上の実行互換性。現行の loader・action が要件を満たす限り、置換にはこれらの再実装を上回る利点が必要になる。

### Drizzle ORM

[接続処理](../modern/packages/db/client.server.ts)は postgres.js を Drizzle に渡す。[テーブル定義](../modern/packages/db/schemas/index.ts)を [RoomRepository](../modern/apps/client/app/domain/repositories/RoomRepository.ts) などで参照し、列とクエリ結果の型を結びつける。型定義と実 DB の一致にはマイグレーション管理が別途必要になる。

| 手段 | クエリを書く基準 | この構成での負担 |
| --- | --- | --- |
| Drizzle | TypeScript のテーブルと SQL に近い式 | 結合条件や索引を設計する |
| Prisma Client | Prisma スキーマから生成するクライアント | 生成工程と実行環境の整合を取る |
| 直接 SQL | SQL 文とバインド変数 | 返却行と TypeScript 型の対応を管理する |

### PostgreSQL

[部屋](../modern/packages/db/schemas/rooms.ts)と[プレイヤー](../modern/packages/db/schemas/players.ts)の対応を[参加情報](../modern/packages/db/schemas/room_players.ts)で表し、[対戦イベント](../modern/packages/db/schemas/game_events.ts)を部屋単位で追える構成です。参加者の一覧と対戦履歴を別々に取得できる一方、結合や絞り込みが増えたらクエリの実行計画を確認する必要があります。

### Supabase

[旧版のゲーム処理](../legacy/src/hooks/useGameLogic.ts)では Firebase SDK を利用する。現行版はプレイヤーや部屋の関係をテーブルで表し、サーバーでの変更とブラウザへの通知を分けて追える。その分、SQL のスキーマ変更と購読条件の両方を維持する必要がある。

### Supabase Realtime

[対戦画面](../modern/apps/client/app/routes/game.$roomID/route.tsx)は部屋 ID で game_events を絞り、postgres_changes 通知を受けて refreshEvents を呼ぶ。画面を離れると購読を解除する。定期取得に比べ、変化のない時の問い合わせを減らせるが、通知が集中すると再取得も増える。見直すときは部屋ごとの通知数と再取得回数を測る。

### Cloudflare Workers

[リクエストの入口](../modern/apps/client/workers/app.ts)から React Router に処理を渡すため、画面生成のために常駐サーバーを管理する必要がありません。Node.js 向けのライブラリを導入するときは Workers で動作するか、必要な環境設定をどう渡すかを確認します。

### Zustand

[通知ストア](../modern/apps/client/app/stores/toastStore.ts)と[表示部品](../modern/apps/client/app/components/Toast.tsx)を分けて、複数画面から通知を出せるようにしています。画面内で完結する状態は React のローカル state に置く方が、変更元を追いやすくなります。

### Tailwind CSS

[ボタン](../modern/apps/client/app/components/ui/Button.tsx)では、見た目を JSX と一緒に確認できます。複雑なカード表現には[専用 CSS](../modern/apps/client/app/routes/decks/styles/card-content.css)も併用しています。

### Vite

[Vite 設定](../modern/apps/client/vite.config.ts)で Cloudflare の SSR 環境、React Router、Tailwind CSS、パス解決を組み合わせます。設定を一か所で確認できる一方、プラグインの更新時は開発環境と本番ビルドの両方を確認する必要があります。

## 5. 技術選定の振り返り

以下は今後の確認項目です。

| 観点 | 確認すること |
| --- | --- |
| AI による変更 | 型検査で検出できた不具合と、実行後に見つかったルールの誤りを分けて記録する |
| 責務の分離 | カードの表示だけを変える際に、対戦処理まで変更する必要があったかを振り返る |
| 遅延 | カードを出してから相手の画面に反映されるまでの時間を測る |
| DB 負荷 | 1ターンあたりの通知数と再取得回数を比較し、重複した取得を調べる |
| 運用費 | 月間の利用量を無料枠と照合し、想定人数で継続できるか確認する |

## 直接依存の一覧

依存定義ごとの宣言です。開発用・任意のものを含み、実行時の利用を保証しません。バージョンはリンク先を参照してください。

### [legacy/package.json](../legacy/package.json)

- dependencies · `@testing-library/jest-dom`, `@testing-library/react`, `@testing-library/user-event`, `@types/jest`, `@types/node`, `@types/react`, `@types/react-dom`, `csv-parse`, `firebase`

- dependencies · `papaparse`, `react`, `react-dom`, `react-router-dom`, `react-scripts`, `typescript`, `uuid`, `web-vitals`

- devDependencies · `@types/papaparse`, `@types/uuid`, `gh-pages`

### [modern/apps/client/package.json](../modern/apps/client/package.json)

- dependencies · `@packages/db`, `@supabase/supabase-js`, `@types/papaparse`, `isbot`, `lucide-react`, `papaparse`, `react`, `react-dom`, `react-router`

- dependencies · `zustand`

- devDependencies · `@cloudflare/vite-plugin`, `@react-router/dev`, `@tailwindcss/vite`, `@types/node`, `@types/react`, `@types/react-dom`, `tailwindcss`, `typescript`, `vite`

- devDependencies · `vite-tsconfig-paths`, `wrangler`

### [modern/package.json](../modern/package.json)

- devDependencies · `@biomejs/biome`, `@dotenvx/dotenvx`, `knip`, `lefthook`

### [modern/packages/db/package.json](../modern/packages/db/package.json)

- dependencies · `dotenv`, `drizzle-orm`, `postgres`

- devDependencies · `drizzle-kit`, `supabase`, `tsx`, `typescript`

## 比較に使った公式資料

- [reactrouter.com — rendering](https://reactrouter.com/start/framework/rendering)
- [supabase.com — postgres-changes](https://supabase.com/docs/guides/realtime/postgres-changes)
- [www.typescriptlang.org — typescript-from-scratch](https://www.typescriptlang.org/docs/handbook/typescript-from-scratch)
- [nextjs.org — server-and-client-components](https://nextjs.org/docs/app/getting-started/server-and-client-components)
- [orm.drizzle.team — select](https://orm.drizzle.team/docs/select)
- [www.prisma.io — generating-prisma-client](https://www.prisma.io/docs/orm/v6/prisma-client/setup-and-configuration/generating-prisma-client)
