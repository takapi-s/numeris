/**
 * `POST /api/ui-events` の入力検証（純粋関数）。
 *
 * - 1リクエスト 20 件 / 16KB 上限。超えたら 400（黙って捨てない）
 * - `screen` / `controlId` は必須（空文字・欠損は 400）
 * - `payload` は object のみ。禁止キー（token 等）は 400
 * - `playerId` は**受け取らない**（セッションから解決する。偽装防止）
 */

import { assertNoForbiddenKeys } from "../game/domain/gameLog";

export const MAX_UI_EVENTS_PER_REQUEST = 20;
export const MAX_UI_EVENTS_BYTES = 16 * 1024;

export type UiEventInput = {
  screen: string;
  controlId: string;
  actionId: string | null;
  roomId: number | null;
  gameId: number | null;
  clientSeq: number | null;
  payload: Record<string, unknown>;
};

export type UiEventBatchResult =
  | { ok: true; events: UiEventInput[] }
  | { ok: false; status: 400; message: string };

function optionalInt(value: unknown): number | null {
  if (typeof value === "number" && Number.isInteger(value)) return value;
  if (typeof value === "string" && /^\d+$/.test(value)) return Number(value);
  return null;
}

function optionalString(value: unknown, maxLength = 200): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed.slice(0, maxLength);
}

export function parseUiEventBatch(raw: string): UiEventBatchResult {
  if (new TextEncoder().encode(raw).length > MAX_UI_EVENTS_BYTES) {
    return { ok: false, status: 400, message: "リクエストが大きすぎます（16KBまで）。" };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, status: 400, message: "JSON として読めません。" };
  }

  const list = (parsed as { events?: unknown })?.events;
  if (!Array.isArray(list)) {
    return { ok: false, status: 400, message: "events は配列で指定してください。" };
  }
  if (list.length === 0) {
    return { ok: false, status: 400, message: "events が空です。" };
  }
  if (list.length > MAX_UI_EVENTS_PER_REQUEST) {
    return {
      ok: false,
      status: 400,
      message: `1リクエストは${MAX_UI_EVENTS_PER_REQUEST}件までです（${list.length}件）。`,
    };
  }

  const events: UiEventInput[] = [];
  for (const [index, item] of list.entries()) {
    if (typeof item !== "object" || item === null) {
      return { ok: false, status: 400, message: `${index}件目がオブジェクトではありません。` };
    }
    const record = item as Record<string, unknown>;
    const screen = optionalString(record.screen, 40);
    const controlId = optionalString(record.controlId, 60);
    if (!screen) return { ok: false, status: 400, message: `${index}件目: screen は必須です。` };
    if (!controlId) {
      return { ok: false, status: 400, message: `${index}件目: controlId は必須です。` };
    }

    const payloadRaw = record.payload ?? {};
    if (typeof payloadRaw !== "object" || payloadRaw === null || Array.isArray(payloadRaw)) {
      return { ok: false, status: 400, message: `${index}件目: payload は object で指定してください。` };
    }
    const payload = payloadRaw as Record<string, unknown>;
    try {
      assertNoForbiddenKeys(payload);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { ok: false, status: 400, message: `${index}件目: ${message}` };
    }

    events.push({
      screen,
      controlId,
      actionId: optionalString(record.actionId, 80),
      roomId: optionalInt(record.roomId),
      gameId: optionalInt(record.gameId),
      clientSeq: optionalInt(record.clientSeq),
      payload,
    });
  }

  return { ok: true, events };
}
