import { applyOnPlay, applyTraitsOnTurnStart, canPlayWithTraits } from "../abilities/AbilityEngine";
import type { AbilityDefinition } from "../abilities/AbilityTypes";
import type { GameCard, GameState, GameStatus } from "./GameState";

function normalizeState(state: GameState): GameState {
  const legacyState = state as GameState & {
    status?: GameStatus;
    winnerPlayerId?: string | null;
  };
  legacyState.status ??= "playing";
  legacyState.winnerPlayerId ??= null;
  return legacyState;
}

/** Fisher-Yates。legacy/src/hooks/useGameLogic.ts の shuffle と同じ並べ方。 */
function shuffle<T>(cards: T[]): T[] {
  const result = [...cards];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const left = result[i];
    const right = result[j];
    if (left === undefined || right === undefined) continue;
    result[i] = right;
    result[j] = left;
  }
  return result;
}

export class Game {
  constructor(
    private state: GameState,
    private abilitiesByName: Map<string, AbilityDefinition>,
  ) {
    this.state = normalizeState(state);
  }

  static from(state: GameState, abilities: AbilityDefinition[]): Game {
    return new Game(state, new Map(abilities.map((a) => [a.name, a])));
  }

  getState(): GameState {
    return this.state;
  }

  startTurn(): void {
    if (this.state.status !== "playing") return;
    applyTraitsOnTurnStart(this.state, this.abilitiesByName);
  }

  draw(actorPlayerId: string, n = 1): void {
    if (this.state.status !== "playing") return;
    this.assertTurn(actorPlayerId);
    const hand = this.state.hands[actorPlayerId];
    const actorHand = hand ?? [];
    if (!hand) this.state.hands[actorPlayerId] = actorHand;
    for (let i = 0; i < n; i++) {
      // legacy と同じく、山札が尽きたら捨て札を丸ごと再シャッフルして山札に戻す。
      // 捨て札も空のときだけ引き分けで終了する。
      if (this.state.deck.length === 0 && !this.reshuffleDiscardIntoDeck()) {
        this.state.status = "draw";
        this.state.winnerPlayerId = null;
        return;
      }
      const c = this.state.deck.shift();
      if (!c) {
        this.state.status = "draw";
        this.state.winnerPlayerId = null;
        return;
      }
      actorHand.push(c);
    }
  }

  pass(actorPlayerId: string): void {
    if (this.state.status !== "playing") return;
    this.assertTurn(actorPlayerId);
    this.endTurn();
  }

  playCard(
    actorPlayerId: string,
    cardId: string,
    options?: { targetCardId?: string; targetPlayerId?: string },
  ): void {
    if (this.state.status !== "playing") return;
    this.assertTurn(actorPlayerId);
    const hand = this.state.hands[actorPlayerId] ?? [];
    const idx = hand.findIndex((c) => c.id === cardId);
    if (idx < 0) throw new Error("Card not in hand");

    const card = hand[idx];
    if (!card) throw new Error("Card not in hand");
    const top = this.state.discardPile[0] ?? null;

    const baseCanPlay = !top || top.color === card.color || top.number === card.number;
    const ability = card.abilityName ? (this.abilitiesByName.get(card.abilityName) ?? null) : null;

    // canPlayRule は trait より優先する。"never" は虹でも覆せない。
    const rule = ability?.canPlayRule ?? null;
    if (rule?.type === "never") throw new Error("Cannot play this card");
    const ruleBase = rule?.type === "always" ? true : baseCanPlay;
    const canPlay = canPlayWithTraits(ruleBase, ability?.traitEffects);
    if (!canPlay) throw new Error("Cannot play this card");

    hand.splice(idx, 1);
    this.state.discardPile.unshift(card);

    const control = ability
      ? applyOnPlay(this.state, ability, {
          actorPlayerId,
          playedCard: {
            id: card.id,
            color: card.color,
            number: card.number,
            abilityName: card.abilityName ?? null,
          },
          targetCardId: options?.targetCardId,
          targetPlayerId: options?.targetPlayerId,
          abilitiesByName: this.abilitiesByName,
        })
      : { skipNext: false, extraTurn: false };

    // legacy と同じく、プレイした本人だけでなく turnOrder 全員の手札を走査する。
    const winner = this.findWinner();
    if (winner) {
      this.state.status = "finished";
      this.state.winnerPlayerId = winner;
      return;
    }

    // 「もう一度」は手番を進めない。
    if (control.extraTurn) return;

    this.endTurn(control.skipNext ? 2 : 1);
  }

  /** legacy/src/hooks/useGameLogic.ts:456-472 と同じく、捨て札を丸ごと山札へ戻す。 */
  private reshuffleDiscardIntoDeck(): boolean {
    if (this.state.discardPile.length === 0) return false;
    this.state.deck = shuffle(this.state.discardPile);
    this.state.discardPile = [];
    return true;
  }

  /** legacy/src/hooks/useGameLogic.ts:419-428 と同じく、turnOrder 順に最初の手札0を勝者とする。 */
  private findWinner(): string | null {
    for (const playerId of this.state.turnOrder) {
      const hand = this.state.hands[playerId] ?? [];
      if (hand.length === 0) return playerId;
    }
    return null;
  }

  private assertTurn(playerId: string) {
    if (this.state.currentTurnPlayerId !== playerId) throw new Error("Not your turn");
  }

  private endTurn(steps = 1) {
    const idx = this.state.turnOrder.indexOf(this.state.currentTurnPlayerId);
    const length = this.state.turnOrder.length;
    const nextIdx = (((idx + this.state.direction * steps) % length) + length) % length;
    const nextPlayerId = this.state.turnOrder[nextIdx];
    if (!nextPlayerId) throw new Error("Turn order is empty");
    this.state.currentTurnPlayerId = nextPlayerId;
    this.state.turnNumber += 1;
  }
}

export function makeInitialState(args: {
  players: Array<{ playerId: string; displayName: string }>;
  deck: GameCard[];
}): GameState {
  const order = args.players.map((p) => p.playerId);
  const hands: Record<string, GameCard[]> = {};
  for (const pid of order) hands[pid] = [];
  // deal 7
  for (let i = 0; i < 7; i++) {
    for (const pid of order) {
      const c = args.deck.shift();
      if (!c) break;
      const hand = hands[pid];
      if (!hand) throw new Error("Player hand is missing");
      hand.push(c);
    }
  }
  const firstPlayerId = order[0];
  if (!firstPlayerId) throw new Error("At least one player is required");
  const first = args.deck.shift();
  return {
    version: 1,
    startedAt: new Date().toISOString(),
    players: args.players,
    turnOrder: order,
    currentTurnPlayerId: firstPlayerId,
    direction: 1,
    deck: args.deck,
    discardPile: first ? [first] : [],
    hands,
    appliedTraits: {},
    turnNumber: 1,
    status: "playing",
    winnerPlayerId: null,
  };
}
