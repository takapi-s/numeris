# Numeris

このリポジトリは **2つのプロジェクト** を含みます。

- **`modern/`**: 現行実装（React Router v7 + SSR/Workers + Supabase）
- **`legacy/`**: 旧CRA実装（Firebase + React Router v6）

## 技術選定

5〜10人程度で遊ぶカードゲームです。対戦相手の操作をリアルタイムに反映しながら、維持費を無料枠内に収めることを目標にしています。現行版は React Router v7 と Cloudflare Workers で画面とサーバー処理をまとめ、Drizzle で PostgreSQL を操作します。対戦中の変更通知には Supabase Realtime を使います。旧版は CRA と Firebase の構成です。

[仕組み・代替案・依存関係](docs/tech-stack.md)

## 起動

### modern

`modern/` 配下の README を参照してください。

### legacy

`legacy/` 配下で `npm install` → `npm start`。

