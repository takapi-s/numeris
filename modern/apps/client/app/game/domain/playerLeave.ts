import type { GameState } from "./GameState";

export type PlayerLeaveResult = {
  /** 退出を反映した新しい状態（渡した状態は変更しない）。 */
  state: GameState;
  /** 退出によってゲームが終了したか（残り 1 人 = 不戦勝）。 */
  didFinish: boolean;
  /** 退出したプレイヤーの表示名（通知・イベント用）。 */
  displayName: string;
};

/**
 * 対戦中のプレイヤー退出を状態へ反映する（純粋関数。渡された state は変更しない）。
 *
 * 決めごと:
 * - 2 人対戦などで残り 1 人になったら、残った人の勝ち（不戦勝）で `finished`。
 *   引き分けにはしない（残った人を罰しないため）。
 * - 3 人以上残るなら続行する。退出者の手札は捨て札の一番上へ戻す。
 * - 退出者が現在の手番なら、手番は「退出者の次に残っている人」へ進める。方向は維持。
 * - 退出していない人の手番は動かさない（ターン番号・ドロー済みフラグも維持）。
 * - 人数が変わるので、デッドロック判定の `stalledTurns` は 0 に戻す（退出は進捗として扱う）。
 *
 * @returns 退出を反映できないとき（既に終了・その人が対戦に居ない）は `null`
 */
export function applyPlayerLeave(state: GameState, playerId: string): PlayerLeaveResult | null {
  if (state.status !== "playing") return null;

  const order = state.turnOrder ?? [];
  const removedIndex = order.indexOf(playerId);
  if (removedIndex < 0) return null;

  const next: GameState = structuredClone(state) as GameState;
  const displayName =
    next.players?.find((p) => p.playerId === playerId)?.displayName ?? "プレイヤー";
  const wasCurrentTurn = next.currentTurnPlayerId === playerId;
  const direction = next.direction === -1 ? -1 : 1;

  // 退出者の手札は捨て札の一番上へ戻す（カードを消さない）。
  const hand = next.hands?.[playerId] ?? [];
  if (hand.length > 0) {
    next.discardPile = [...hand, ...(next.discardPile ?? [])];
  }

  next.hands = Object.fromEntries(
    Object.entries(next.hands ?? {}).filter(([id]) => id !== playerId),
  );
  next.players = (next.players ?? []).filter((p) => p.playerId !== playerId);
  next.turnOrder = order.filter((id) => id !== playerId);
  next.lastLeft = { playerId, displayName };
  next.stalledTurns = 0;

  // 残り 1 人（または 0 人）になったら不戦勝で終了。引き分けにはしない。
  if (next.turnOrder.length <= 1) {
    next.status = "finished";
    next.winnerPlayerId = next.turnOrder[0] ?? null;
    next.drawReason = null;
    next.finishReason = "player_left";
    return { state: next, didFinish: true, displayName };
  }

  if (wasCurrentTurn) {
    // 退出者の次から方向どおりに探し、残っている最初の人へ手番を渡す。
    let following: string | null = null;
    for (let step = 1; step <= order.length; step += 1) {
      const index =
        (((removedIndex + direction * step) % order.length) + order.length) % order.length;
      const candidate = order[index];
      if (candidate && candidate !== playerId) {
        following = candidate;
        break;
      }
    }
    if (following) next.currentTurnPlayerId = following;
    next.turnNumber += 1;
    next.hasDrawnThisTurn = false;
  }

  return { state: next, didFinish: false, displayName };
}
