import { applyOnPlay, applyTraitsOnTurnStart, canPlayWithTraits } from "../abilities/AbilityEngine";
import type { AbilityDefinition } from "../abilities/AbilityTypes";
import { createPlayControl } from "../abilities/AbilityTypes";
import type { DrawReason, GameCard, GameState, GameStatus } from "./GameState";
import { drawOneCard, reshuffleDiscardIntoDeck } from "./drawPile";

let warnedMissingHands = false;

/** 進行不能につながる不整合は、調査できるように 1 回だけ警告する。 */
function warnMissingHands(playerIds: string[]): void {
  if (warnedMissingHands) return;
  warnedMissingHands = true;
  if (typeof console === "undefined") return;
  console.warn(
    `[game] turnOrder に居るが hand が無いプレイヤー: ${playerIds.join(", ")}（勝者判定から除外します）`,
  );
}

function normalizeState(state: GameState): GameState {
  const legacyState = state as GameState & {
    status?: GameStatus;
    winnerPlayerId?: string | null;
    drawReason?: DrawReason | null;
    stalledTurns?: number;
    hasDrawnThisTurn?: boolean;
    lastLeft?: { playerId: string; displayName: string } | null;
    lastPassed?: { playerId: string; displayName: string; turnNumber: number } | null;
    finishReason?: "player_left" | null;
  };
  // hands は配列だけを残す。turnOrder に居るのに hands が無い人へ
  // 空配列を埋めると「手札 0 枚＝勝者」の誤判定を再生産するので埋めない。
  const rawHands = (legacyState.hands ?? {}) as Record<string, unknown>;
  const hands: Record<string, GameCard[]> = {};
  for (const [playerId, value] of Object.entries(rawHands)) {
    if (Array.isArray(value)) hands[playerId] = value as GameCard[];
  }
  legacyState.hands = hands;
  const missingHands = (legacyState.turnOrder ?? []).filter((pid) => !(pid in hands));
  if (missingHands.length > 0) warnMissingHands(missingHands);

  legacyState.status ??= "playing";
  legacyState.winnerPlayerId ??= null;
  legacyState.drawReason ??= null;
  legacyState.stalledTurns ??= 0;
  legacyState.hasDrawnThisTurn ??= false;
  legacyState.lastLeft ??= null;
  legacyState.lastPassed ??= null;
  legacyState.finishReason ??= null;
  legacyState.lastAbilityEvents ??= null;
  legacyState.lastPlay ??= null;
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
      const c = drawOneCard(this.state);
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
    // 出せるカードが残っているなら詰みではないので、デッドロック扱いにしない。
    this.noteTurnOutcome(actorPlayerId);
    this.advanceTurn();
  }

  pass(actorPlayerId: string): void {
    if (this.state.status !== "playing") return;
    this.assertTurn(actorPlayerId);
    // 引ける状況なら、まず山札から引いてからパスする。
    // 引くこと自体が不可能（山札0かつ捨て札1枚＝再シャッフル不可）なときは許可する。
    if (!this.state.hasDrawnThisTurn && this.canDrawAny()) {
      throw new Error("まず山札から引いてください。");
    }
    // 出せるカードがあるなら「詰んでいない」のでデッドロック扱いにしない。
    this.noteTurnOutcome(actorPlayerId);
    this.advanceTurn();
    // 画面の「〈名前〉さんがパスしました」用。手番が進んだ後の turnNumber を識別子にする。
    const displayName =
      this.state.players.find((p) => p.playerId === actorPlayerId)?.displayName ?? "プレイヤー";
    this.state.lastPassed = {
      playerId: actorPlayerId,
      displayName,
      turnNumber: this.state.turnNumber,
    };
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

    if (!this.isPlayableCard(card)) throw new Error("Cannot play this card");
    const ability = card.abilityName ? (this.abilitiesByName.get(card.abilityName) ?? null) : null;

    const handCountBefore = hand.length;
    hand.splice(idx, 1);
    // 「最後の 1 枚を出した」か（＝出した直後に 0 枚）。
    const playedLastCard = hand.length === 0;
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
      : createPlayControl();

    // copy のスキップ理由などを UI / ログへ渡せるように残す。
    this.state.lastAbilityEvents = control.abilityEvents ?? [];
    this.state.lastPlay = {
      actorPlayerId,
      cardId: card.id,
      playedLastCard,
      handCountBefore,
      handCountAfterPlay: hand.length,
    };
    this.markProgress();
    // 0 枚になったら勝ち（出して・渡して・捨てて のいずれでも）。
    // hands にキーが無い人は対象外（欠損を 0 枚と見なさない）。
    this.resolveHands(actorPlayerId, playedLastCard);
    if (this.state.status !== "playing") return;

    // 「もう一度」は手番を進めないが、新しい手番として任意ドローは引き直せる。
    if (control.extraTurn) {
      this.state.hasDrawnThisTurn = false;
      return;
    }

    this.advanceTurn(control.skipNext ? 2 : 1);
  }

  /**
   * 場の一番上に対して、このカードが出せるか。
   * playCard と pass 時のデッドロック判定で同じロジックを使う。
   */
  private isPlayableCard(card: GameCard): boolean {
    const top = this.state.discardPile[0] ?? null;
    const baseCanPlay = !top || top.color === card.color || top.number === card.number;
    const ability = card.abilityName ? (this.abilitiesByName.get(card.abilityName) ?? null) : null;

    // canPlayRule は trait より優先する。"never" は虹でも覆せない。
    const rule = ability?.canPlayRule ?? null;
    if (rule?.type === "never") return false;
    const ruleBase = rule?.type === "always" ? true : baseCanPlay;
    return canPlayWithTraits(ruleBase, ability?.traitEffects);
  }

  /** そのプレイヤーに合法手が 1 つでもあるか。 */
  private hasLegalMove(playerId: string): boolean {
    const hand = this.state.hands[playerId] ?? [];
    return hand.some((card) => this.isPlayableCard(card));
  }

  /** 山札か捨て札が残っていて、引く余地があるか。 */
  private canDrawAny(): boolean {
    // 場の一番上を残す仕様なので、捨て札 1 枚だけでは再シャッフルできない。
    return this.state.deck.length > 0 || this.state.discardPile.length >= 2;
  }

  /**
   * 手番を手放したときの進捗判定。
   * 合法手か引く余地が残っていれば「まだ進める」ので進捗として扱い、
   * どちらも無いときだけ詰み（デッドロック候補）として数える。
   */
  private noteTurnOutcome(playerId: string) {
    if (this.hasLegalMove(playerId) || this.canDrawAny()) this.markProgress();
    else this.markStalled();
  }

  /** legacy/src/hooks/useGameLogic.ts:456-472 と同じく、捨て札を丸ごと山札へ戻す。 */
  private reshuffleDiscardIntoDeck(): boolean {
    return reshuffleDiscardIntoDeck(this.state);
  }

  /**
   * 手札が 0 枚になった人を調べる。
   * 1 人だけなら勝者、2 人以上なら同時上がりとして引き分け。
   *
   * - `hands` にキーが無い（配列でない）プレイヤーは**対象外**。
   *   欠損を「0 枚」と解釈すると、途中参加や古い状態で誤って勝者になる。
   * - `actorPlayerId` を渡したときは「そのプレイで 0 枚になった人」だけを勝者にする。
   */
  private resolveHands(actorPlayerId?: string, _playedLastCard = true): void {
    const hands = this.state.hands ?? {};
    if (actorPlayerId !== undefined && !Array.isArray(hands[actorPlayerId])) {
      // hands にキーが無い人は勝者候補にしない（欠損 ≠ 0 枚）。
      return;
    }

    // 手札が「配列として存在する」人だけを走査する（キー欠損は 0 枚ではない）。
    const emptyHands = this.state.turnOrder.filter((playerId) => {
      const hand = hands[playerId];
      return Array.isArray(hand) && hand.length === 0;
    });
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
    lastLeft: null,
    lastPassed: null,
    finishReason: null,
  };
}
