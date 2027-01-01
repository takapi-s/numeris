import type { GameCard, GameState } from "./GameState";

/** ゲーム画面の「場」と「手番」の表示値。描画はテストできないので分岐をここに閉じ込める。 */
export type GameTableView = {
  /** 手番のプレイヤーID。状態が壊れている場合は null。 */
  currentTurnPlayerId: string | null;
  currentTurnDisplayName: string | null;
  /** 見ている人が手番か。 */
  isViewerTurn: boolean;
  /** 捨て札の一番上（次に合わせるカード）。 */
  discardTop: GameCard | null;
  discardCount: number;
  deckCount: number;
  /** 自分以外のプレイヤーと残り手札枚数。 */
  opponents: Array<{ playerId: string; displayName: string; handCount: number }>;
};

const EMPTY: GameTableView = {
  currentTurnPlayerId: null,
  currentTurnDisplayName: null,
  isViewerTurn: false,
  discardTop: null,
  discardCount: 0,
  deckCount: 0,
  opponents: [],
};

export function describeGameTable(
  state: GameState | null | undefined,
  viewerPlayerId: string,
): GameTableView {
  if (!state) return EMPTY;

  const currentTurnPlayerId = state.currentTurnPlayerId ?? null;
  const currentTurnDisplayName =
    state.players?.find((p) => p.playerId === currentTurnPlayerId)?.displayName ?? null;

  const discardPile = state.discardPile ?? [];
  const deck = state.deck ?? [];
  const hands = state.hands ?? {};

  const opponents = (state.players ?? [])
    .filter((p) => p.playerId !== viewerPlayerId)
    .map((p) => ({
      playerId: p.playerId,
      displayName: p.displayName,
      handCount: hands[p.playerId]?.length ?? 0,
    }));

  return {
    currentTurnPlayerId,
    currentTurnDisplayName,
    isViewerTurn: currentTurnPlayerId === viewerPlayerId,
    discardTop: discardPile[0] ?? null,
    discardCount: discardPile.length,
    deckCount: deck.length,
    opponents,
  };
}
