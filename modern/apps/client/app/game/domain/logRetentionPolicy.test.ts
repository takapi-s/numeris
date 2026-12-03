import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * 方針テスト: ログ（game_events / ui_events）は削除しない（2026-12-03 決定）。
 * 掃除スクリプトやエクスポートに DELETE が戻ってきたら、ここで落ちる。
 */
const repoRoot = path.resolve(__dirname, "../../../../../..");

function read(relative: string): string {
  return fs.readFileSync(path.join(repoRoot, relative), "utf8");
}

describe("ログ保持の方針（削除しない）", () => {
  it("e2e/cleanup.mjs は game_events / ui_events を削除しない", () => {
    const text = read("modern/e2e/cleanup.mjs").toLowerCase();
    expect(text).not.toMatch(/delete\s+from\s+game_events/);
    expect(text).not.toMatch(/delete\s+from\s+ui_events/);
    // 部屋とプレイヤーは消してよい
    expect(text).toMatch(/delete\s+from\s+rooms/);
    expect(text).toMatch(/delete\s+from\s+players/);
  });

  it("マイグレーション 0008 で FK が SET NULL になっている", () => {
    const sql = read("modern/packages/db/supabase/migrations/0008_logs_survive_parent_delete.sql");
    // コメント行（--）は説明文なので判定から外す
    const statements = sql
      .split("\n")
      .filter((line) => !line.trim().startsWith("--"))
      .join("\n");
    expect(statements).toMatch(/game_events[\s\S]*ON DELETE SET NULL/);
    expect(statements).toMatch(/ui_events[\s\S]*ON DELETE SET NULL/);
    expect(statements).toMatch(/DROP NOT NULL/i);
    expect(statements).not.toMatch(/ON DELETE CASCADE/);
  });

  it("スキーマ定義が SET NULL になっている（CASCADE に戻っていない）", () => {
    for (const file of ["modern/packages/db/schemas/game_events.ts", "modern/packages/db/schemas/ui_events.ts"]) {
      const text = read(file);
      expect(text).toMatch(/"set null"/);
      // onUpdate: "cascade" は残してよい（削除の連鎖だけを禁止する）
      expect(text).not.toMatch(/onDelete:\s*"cascade"/);
    }
  });

  it("ドキュメントに保持期間による削除の記述が残っていない", () => {
    for (const file of ["modern/docs/ui-event-logging.md", "modern/docs/debug-logging.md"]) {
      const text = read(file);
      expect(text).toContain("永久");
      expect(text).not.toMatch(/interval '\d+ days'/);
      expect(text).not.toMatch(/500万行を超えたら/);
    }
  });
});
