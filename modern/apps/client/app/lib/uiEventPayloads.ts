/**
 * `ui_events.payload` の組み立て（純粋関数）。
 *
 * 画面側は「押した時点の状態」ではなく **押した結果どうなったか** を残す。
 * ここに判断を集約しておくと、ルートに散ったログ呼び出しの payload が
 * 実装ごとにぶれない（テストはこの関数だけで固定できる）。
 */

import type { GameStatus } from "../game/domain/GameState";

export type LeavePhase = "in_game" | "waiting";

/**
 * 退出が「対戦中」か「待機中」か。
 *
 * - `playing` のときだけ `in_game`。
 * - 終了済み・引き分け・ゲーム未作成は `waiting`（決着後は部屋が waiting に戻る）。
 */
export function leaveRoomPhase(status: GameStatus | null | undefined): LeavePhase {
  return status === "playing" ? "in_game" : "waiting";
}

/**
 * BGM トグルは「どちらへ倒したか」を残す（`bgmOn` は押す前の状態）。
 * あとから「音が出ない」を切り分けるとき、オフにしたのか最初から鳴っていないのか
 * を区別するために必要。
 */
export function bgmTogglePayload(bgmOn: boolean): { enabled: boolean } {
  return { enabled: !bgmOn };
}

/**
 * ルームコード参加は成功/失敗と理由を残す。
 * 失敗理由はサーバーの日本語文言をそのまま入れる（クライアントで作り直さない）。
 * 文言が空でも「失敗した」ことは落とさない（`unknown` を入れる）。
 */
export function joinByCodePayload(
  ok: boolean,
  reason?: string | null,
): { ok: boolean; reason?: string } {
  if (ok) return { ok: true };
  const trimmed = reason?.trim();
  return { ok: false, reason: trimmed && trimmed.length > 0 ? trimmed : "unknown" };
}
