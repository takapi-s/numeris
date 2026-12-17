# 技術選定

5〜10人程度で遊ぶカードゲームです。対戦相手の操作をリアルタイムに反映しながら、維持費を無料枠内に収めることを目標にしています。

## 開発の背景と設計

旧版で利用していた Firebase の構成を続けるには課金が必要になったため、構成を見直しました。想定利用者は5〜10人程度です。費用を抑えることに加え、相手がカードを出すたびに全員が手動で画面を更新せずに済むことを重視しました。

例えば、相手がカードを出したら、同じ部屋の画面に変更を伝える必要があります。現行版では PostgreSQL にある対戦イベントの変更を Supabase Realtime で購読し、通知をきっかけに最新の情報を読み直します。React Router は画面ごとの取得・更新を、Drizzle はサーバーからの DB 操作を担当します。無料枠に収まるかは人数だけでは決まらないため、対戦ごとの通知数と再取得回数が見直しの目安になります。

開発の背景は開発者の説明に基づきます。以下の代替案は事後比較です。個々のライブラリについて、明記したもの以外は採用時の比較の有無や決め手が不明です。

## 処理の流れと事後比較

### 新旧の構成

[旧版](../legacy/package.json)は Create React App・React Router v6・Firebase で、[現行版](../modern/apps/client/package.json)とはビルド方法もデータアクセスも異なる。

### TypeScript と React

TypeScript を選んだ理由は、AI が生成したコードの型の不整合を実行前に検出できることです。例えば、プレイヤー情報のプロパティ名を変更した際、生成された画面コードに古い名前が残っていれば型検査で見つけられます。

[対戦ルート](../modern/apps/client/app/routes/game.$roomID/route.tsx)では loader の戻り値を LoaderData として表し、[ドメイン型](../modern/apps/client/app/domain/types.ts)で DB 操作の型を共有する。JavaScript だけの場合と比べ、プロパティの変更がどの呼び出しを壊すかを実行前に追いやすい。型は変換時に消えるので、フォームや外部通知の値は実行時に確認する必要がある。

React は状態から表示を組み立て、購読の開始と解除には effect を使う。Vue のリアクティブな参照とライフサイクルでも同じ管理ができる。置換する場合は JSX に加えルートとフックの移植が必要になる。[Zustand](../modern/apps/client/app/stores/toastStore.ts) は通知状態をコンポーネント外で共有する。単一画面の状態ならローカル state の方が依存を減らせる。

### React Router v7 と Next.js App Router

[Workers の入口](../modern/apps/client/workers/app.ts)からルートへリクエストを渡す。[SSR が有効](../modern/apps/client/react-router.config.ts)で、[デッキ画面](../modern/apps/client/app/routes/decks/route.tsx)では loader が読み取り、action が更新を担当する。初回の HTML 生成と操作後のデータ取得をルート単位で追える。処理が増えると画面ファイルが大きくなるため、複数画面に共通の処理は [GameService](../modern/apps/client/app/domain/GameService.ts) などへ分ける。

Next.js でも SSR は可能。App Router はファイル配置でルートを定め、Server Components と操作を担う Client Components の境界を設計する。移行時の具体的な検証点は、初期データの受け渡し、更新後の再取得、ブラウザでの購読、Workers 上の実行互換性。現行の loader・action が要件を満たす限り、置換にはこれらの再実装を上回る利点が必要になる。

### Drizzle・PostgreSQL・Supabase

[接続処理](../modern/packages/db/client.server.ts)は postgres.js を Drizzle に渡す。[テーブル定義](../modern/packages/db/schemas/index.ts)を [RoomRepository](../modern/apps/client/app/domain/repositories/RoomRepository.ts) などで参照し、列とクエリ結果の型を結びつける。型定義と実 DB の一致にはマイグレーション管理が別途必要になる。

| 手段 | クエリを書く基準 | この構成での負担 |
| --- | --- | --- |
| Drizzle | TypeScript のテーブルと SQL に近い式 | 結合条件や索引を設計する |
| Prisma Client | Prisma スキーマから生成するクライアント | 生成工程と実行環境の整合を取る |
| 直接 SQL | SQL 文とバインド変数 | 返却行と TypeScript 型の対応を管理する |

[対戦画面](../modern/apps/client/app/routes/game.$roomID/route.tsx)は部屋 ID で game_events を絞り、postgres_changes 通知を受けて refreshEvents を呼ぶ。画面を離れると購読を解除する。定期取得に比べ、変化のない時の問い合わせを減らせるが、通知が集中すると再取得も増える。見直すときは部屋ごとの通知数と再取得回数を測る。

### ビルド・スタイル・旧版との違い

[Vite 設定](../modern/apps/client/vite.config.ts)は Cloudflare プラグインの SSR 環境と React Router のビルドを結び、Tailwind CSS とパス解決を同じ処理に組み込む。常駐 Node.js サーバーと比較すると、Workers では環境バインディングの受け渡しとライブラリの互換性が検証点になる。Tailwind のクラスは小さな調整を JSX 内で完結できるが、複雑なカード表現には[専用 CSS](../modern/apps/client/app/routes/decks/styles/card-content.css)も併用している。

[旧版のゲーム処理](../legacy/src/hooks/useGameLogic.ts)では Firebase SDK を利用する。現行版はプレイヤーや部屋の関係をテーブルで表し、サーバーでの変更とブラウザへの通知を分けて追える。その分、SQL のスキーマ変更と購読条件の両方を維持する必要がある。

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
