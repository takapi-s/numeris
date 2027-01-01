/**
 * 対象選択の待ち状態（「手札を選ぶ」）を扱う純粋関数。
 *
 * 画面は `selectedCardId` / `targetPlayerId` / `targetCardId` の3つで待ち状態を持つ。
 * ここを route の中だけで判定すると、パス・相手の手番・対象の消失といった
 * 「待ち状態が残ってよい理由が無い」場面を取りこぼして、以後のカード操作を塞ぐ。
 */
export type PendingSelection = {
  selectedCardId: string | null;
  targetPlayerId: string | null;
  targetCardId: string | null;
};

export const NO_PENDING_SELECTION: PendingSelection = {
  selectedCardId: null,
  targetPlayerId: null,
  targetCardId: null,
};

export function hasPendingSelection(selection: PendingSelection): boolean {
  return Boolean(selection.selectedCardId || selection.targetPlayerId || selection.targetCardId);
}

/**
 * 状態の更新後に残してよい選択だけを返す。
 * - 自分の手番でなくなった（パス・カードを出した・相手の手番が来た）→ 全部解除
 * - 選んだカードが手札から消えた（出した・渡した・捨てた）→ 全部解除
 * - 対象に選んだカードが手札から消えた → 対象だけ解除（カード選択は残す）
 * - カード未選択なら対象も残さない
 */
export function releaseStaleSelection(args: {
  selection: PendingSelection;
  isViewerTurn: boolean;
  handIds: readonly string[];
}): PendingSelection {
  const { selection, isViewerTurn, handIds } = args;
  if (!hasPendingSelection(selection)) return NO_PENDING_SELECTION;
  if (!isViewerTurn) return NO_PENDING_SELECTION;

  const selectedCardId = selection.selectedCardId;
  if (!selectedCardId) return NO_PENDING_SELECTION;
  if (!handIds.includes(selectedCardId)) return NO_PENDING_SELECTION;

  const targetCardId =
    selection.targetCardId && handIds.includes(selection.targetCardId)
      ? selection.targetCardId
      : null;
  return { selectedCardId, targetPlayerId: selection.targetPlayerId, targetCardId };
}

/**
 * Escape の1段戻し。対象カード → 対象プレイヤー → カード選択の順に解除する
 * （giveCard の 2 段は「相手 → カード」の順に選ぶので、逆順に戻す）。
 */
export function escapeSelection(selection: PendingSelection): PendingSelection {
  if (selection.targetCardId) return { ...selection, targetCardId: null };
  if (selection.targetPlayerId) return { ...selection, targetPlayerId: null };
  if (selection.selectedCardId) return NO_PENDING_SELECTION;
  return NO_PENDING_SELECTION;
}
