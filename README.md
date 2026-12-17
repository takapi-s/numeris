# Numeris

このリポジトリは **2つのプロジェクト** を含みます。

- **`modern/`**: 現行実装（React Router v7 + SSR/Workers + Supabase）
- **`legacy/`**: 旧CRA実装（Firebase + React Router v6）

## 技術選定

5〜10人程度で遊ぶカードゲームです。対戦相手の操作をリアルタイムに反映しながら、維持費を無料枠内に収めることを目標にしています。

| 技術スタック | 選定理由 |
| --- | --- |
| TypeScript | AI が生成したコードの型の不整合を実行前に検出するため。 |
| React | UI を役割ごとに分け、AI に変更を依頼する範囲を絞りやすくするため。 |
| React Router v7 | デッキの読み込みと保存を同じ画面の処理として管理するため。 |
| Drizzle ORM | テーブル定義を使って、クエリの列名や取得結果の型を検査するため。 |
| PostgreSQL | プレイヤー、部屋、対戦イベントの関係をテーブルで管理するため。 |
| Supabase | PostgreSQL と変更通知を一つのサービスで扱うため。 |
| Supabase Realtime | 同じ部屋で相手がカードを出したときに、最新の対戦情報を取得するため。 |
| Cloudflare Workers | 常時稼働するサーバーを自分で管理せずに、画面生成と更新処理を実行するため。 |
| Zustand | 複数の画面からトースト通知を共通の方法で表示するため。 |
| Tailwind CSS | カードやボタンの余白・配色を共通のクラスで調整するため。 |
| Vite | React Router、Workers、Tailwind CSS のビルド設定をまとめるため。 |

採用時の経緯が未確認の項目は、現行の実装がどの要件に役立つかを記載しています。

[仕組み・代替案・依存関係](docs/tech-stack.md)

## 起動

### modern

`modern/` 配下の README を参照してください。

### legacy

`legacy/` 配下で `npm install` → `npm start`。

