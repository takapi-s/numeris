import type { GameCard, GameState } from "./GameState";

/** Fisher-Yates（`Game.ts` / legacy と同じ並べ方）。 */
function shuffle<T>(cards: T[]): T[] {
  const result = [...cards];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const value = result[i] as T;
    result[i] = result[j] as T;
    result[j] = value;
  }
  return result;
}

/**
 * 山札が空なら、**場の一番上（`discardPile[0]`）を残して**残りをシャッフルし山札へ戻す。
 *
 * 全部戻すと場が空になり、次の人がどのカードでも出せる状態になってしまうため。
 * 残す札が無い（捨て札が 1 枚以下）なら false（＝引けない。上がりではない）。
 */
export function reshuffleDiscardIntoDeck(state: GameState): boolean {
  const top = state.discardPile[0];
  if (!top) return false;
  const rest = state.discardPile.slice(1);
  if (rest.length === 0) return false;
  state.deck = shuffle(rest);
  state.discardPile = [top];
  return true;
}

/**
 * 1 枚引く。**通常ドローと効果ドローで同じ規則**を使うため、ここに集約する。
 * 山札 → 捨て札の再利用 → どちらも尽きたら null。
 * null は「引けない」であって「上がり」ではない（勝者にしない）。
 */
export function drawOneCard(state: GameState): GameCard | null {
  if (state.deck.length === 0 && !reshuffleDiscardIntoDeck(state)) return null;
  return state.deck.shift() ?? null;
}
