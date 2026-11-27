import { applyOnPlay, applyTraitsOnTurnStart, canPlayWithTraits } from "../abilities/AbilityEngine";
import type { AbilityDefinition } from "../abilities/AbilityTypes";
import type { DrawReason, GameCard, GameState, GameStatus } from "./GameState";

function normalizeState(state: GameState): GameState {
  const legacyState = state as GameState & {
    status?: GameStatus;
    winnerPlayerId?: string | null;
    drawReason?: DrawReason | null;
    stalledTurns?: number;
    hasDrawnThisTurn?: boolean;
  };
  legacyState.status ??= "playing";
  legacyState.winnerPlayerId ??= null;
  legacyState.drawReason ??= null;
  legacyState.stalledTurns ??= 0;
  legacyState.hasDrawnThisTurn ??= false;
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

  /**
   * プレイヤーの任意ドロー。1 ターンに 1 回だけ。
   * アビリティによる強制ドローは AbilityEngine が手札を直接増やすので、この制限を受けない。
   */
  draw(actorPlayerId: string, n = 1): void {
    if (this.state.status !== "playing") return;
    this.assertTurn(actorPlayerId);
    if (this.state.hasDrawnThisTurn) throw new Error("このターンはもう引けません。");
    const hand = this.state.hands[actorPlayerId];
    const actorHand = hand ?? [];
    if (!hand) this.state.hands[actorPlayerId] = actorHand;

    let drawn = 0;
    for (let i = 0; i < n; i++) {
      // legacy と同じく、山札が尽きたら捨て札を丸ごと再シャッフルして山札に戻す。
      if (this.state.deck.length === 0 && !this.reshuffleDiscardIntoDeck()) break;
      const c = this.state.deck.shift();
      if (!c) break;
      actorHand.push(c);
      drawn += 1;
    }

    if (drawn > 0) {
      this.state.hasDrawnThisTurn = true;
      this.markProgress();
      return;
    }

    // 山札も捨て札も空で引けない。引き分けにはせず、このターンを飛ばして続行する。
    this.markStalled();
    this.advanceTurn();
  }

  pass(actorPlayerId: string): void {
    if (this.state.status !== "playing") return;
    this.assertTurn(actorPlayerId);
    this.markStalled();
    this.advanceTurn();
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
    this.markProgress();
    this.resolveHands();
    if (this.state.status !== "playing") return;

    // 「もう一度」は手番を進めない。
    if (control.extraTurn) return;

    this.advanceTurn(control.skipNext ? 2 : 1);
  }

  /** legacy/src/hooks/useGameLogic.ts:456-472 と同じく、捨て札を丸ごと山札へ戻す。 */
  private reshuffleDiscardIntoDeck(): boolean {
    if (this.state.discardPile.length === 0) return false;
    this.state.deck = shuffle(this.state.discardPile);
    this.state.discardPile = [];
    return true;
  }

  /**
   * 手札が 0 枚になった人を調べる。
   * 1 人だけなら勝者、2 人以上なら同時上がりとして引き分け。
   */
  private resolveHands(): void {
    const emptyHands = this.state.turnOrder.filter(
      (playerId) => (this.state.hands[playerId] ?? []).length === 0,
    );
    if (emptyHands.length === 0) return;

    if (emptyHands.length === 1) {
      this.state.status = "finished";
      this.state.winnerPlayerId = emptyHands[0] ?? null;
      this.state.drawReason = null;
      return;
    }

    this.state.status = "draw";
    this.state.winnerPlayerId = null;
    this.state.drawReason = "simultaneous";
  }

  /** 手札が減った・増えたなど、状態が前進したターン。 */
  private markProgress() {
    this.state.stalledTurns = 0;
  }

  /** 引けない・出さないで手番を送ったターン。 */
  private markStalled() {
    this.state.stalledTurns = (this.state.stalledTurns ?? 0) + 1;
  }

  private advanceTurn(steps = 1) {
    this.endTurn(steps);
    this.checkDeadlock();
  }

  /**
   * 全員が 1 周ぶん「引けず・出さず」なら、誰も状態を変えられないので引き分けにする。
   * ターン数ではなく「進捗の無いターンの連続数」で判定するため、出せるカードがある
   * 状態では止まらない。
   */
  private checkDeadlock() {
    if (this.state.status !== "playing") return;
    const stalled = this.state.stalledTurns ?? 0;
    if (stalled < this.state.turnOrder.length) return;

    this.state.status = "draw";
    this.state.winnerPlayerId = null;
    this.state.drawReason = "deadlock";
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
    // 手番が変わったので、そのターンの任意ドローは未使用に戻る。
    this.state.hasDrawnThisTurn = false;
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
    drawReason: null,
    stalledTurns: 0,
    hasDrawnThisTurn: false,
  };
}
