/**
 * 自動プレイ検証（第1段・エンジン直結）。
 *
 * `Game` を直接生成し、**合法手の中からランダムに選んで最後まで進める**。
 * 目的は勝敗を付けることではなく、「最後まで遊びきれるか」を合格条件にすること。
 *
 * 検査する不変条件（1 手ごと）:
 *   1. カード保存則: 手札合計 + 山札 + 捨て札（場は `discardPile[0]`）が常に 60 枚・ID も不変
 *   2. 決着: `maxActions` 以内に `finished` / `draw` へ到達する
 *   3. 手番: 手番を終える操作では `turnNumber` が必ず増える（extraTurn 以外で同一手番が続かない）
 *   4. 例外: 合法手を選んでいるのに `throw` が出ない
 *   5. ログ: 本番と同じ `buildPlayLogs` で組み立て、`seq` の欠番なし・play ごとに win_checked/win_declined が 1 行
 *   6. 手札 0: 手札が 0 枚になった瞬間に決着している（winner/draw の整合も含む）
 *
 * 乱数は `Math.random` をシード付き関数へ差し替えて再現可能にする
 * （`Game` / `drawPile` のシャッフルが `Math.random` を使うため）。
 * 実行中だけ差し替え、終了時に必ず元へ戻す。
 */

import { canPlayWithTraits } from "../abilities/AbilityEngine";
import type { AbilityDefinition } from "../abilities/AbilityTypes";
import { ABILITY_RULES } from "../abilities/abilityDefinitions";
import { Game, makeInitialState } from "./Game";
import type { CardColor, GameCard, GameState, GameStatus } from "./GameState";
import { buildPlayLogs } from "./playLogs";
import type { PlayLogRow } from "./playLogs";

export const DEFAULT_MAX_ACTIONS = 1000;
/** 手番が進まないまま同じ人が操作し続けた回数の上限（extraTurn の無限連鎖の検出）。 */
export const DEFAULT_STALL_LIMIT = 100;
export const DECK_CARD_COUNT = 60;
const DECK_COLORS: CardColor[] = ["red", "green", "blue"];
const DECK_NUMBERS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
/** legacy の createDeck() と同じ 2 セット。 */
const DECK_COPIES = 2;

export type AutoplayAnomalyKind =
  | "card_conservation"
  | "unfinished"
  | "exception"
  | "turn_stall"
  | "turn_not_advanced"
  | "log_integrity"
  | "zero_hand_not_finished";

export type AutoplayAnomaly = {
  kind: AutoplayAnomalyKind;
  message: string;
  /** 1 始まりの操作番号。 */
  actionIndex: number;
  turnNumber: number;
  detail: string;
};

export type AutoplayAction = {
  /** 1 始まりの操作番号（シードと合わせて再現の単位）。 */
  index: number;
  actorPlayerId: string;
  type: "draw" | "play" | "pass";
  cardId: string | null;
  /** 出したカードのアビリティ名（play 以外は null）。網羅率の確認に使う。 */
  abilityName: string | null;
  targetCardId: string | null;
  targetPlayerId: string | null;
  /** 操作前の turnNumber。 */
  turnNumber: number;
  statusAfter: GameStatus;
  /** play の勝敗ログの理由（win_checked の reason。勝っていなければ null）。 */
  winReason: string | null;
  handCounts: Record<string, number>;
  totalCards: number;
};

export type AutoplayGameResult = {
  seed: number;
  playerCount: number;
  status: GameStatus;
  winnerPlayerId: string | null;
  drawReason: string | null;
  /** 実行した操作数（draw/play/pass の合計）。 */
  actions: number;
  /** 到達したターン番号。 */
  lastTurnNumber: number;
  actionsLog: AutoplayAction[];
  anomalies: AutoplayAnomaly[];
  /** 失敗時の再現用ダンプ。成功時も終局状態を残す。 */
  finalState: GameState;
};

export type AutoplayPlayerCount = 2 | 3 | 4 | 5;

export type AutoplayOptions = {
  seed: number;
  playerCount: AutoplayPlayerCount;
  abilities: AbilityDefinition[];
  /** アビリティ名 -> デッキに入る枚数（NormalDeck.csv の number 列）。 */
  abilityCounts: ReadonlyMap<string, number>;
  maxActions?: number;
  stallLimit?: number;
  /**
   * ドローの方針。
   * - `playFirst`（既定）: 出せる札があれば出し、出せないときだけ引く（人間の遊び方）
   * - `drawFirst`: 毎ターン必ず引いてから出す。山札が捨て札を再利用するため
   *   手札が減らず、決着しないことがある（`unfinished` を再現するための比較用）
   */
  drawPolicy?: "playFirst" | "drawFirst";
};

/** mulberry32。同じ seed から同じ列を返す。 */
export function createSeededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle<T>(cards: T[]): T[] {
  const result = [...cards];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const left = result[i] as T;
    const right = result[j] as T;
    result[i] = right;
    result[j] = left;
  }
  return result;
}

function pick<T>(items: readonly T[]): T | null {
  if (items.length === 0) return null;
  return items[Math.floor(Math.random() * items.length)] ?? null;
}

/**
 * 本番の `GameService.startGame` と同じ 60 枚デッキを組む。
 * 3 色 × 10 数字 × 2 枚。アビリティは CSV の枚数ぶんプールに入れ、
 * シャッフル後にカードへ 1 枚ずつ割り当てる（本番と同じく、プールが余れば捨てる）。
 */
export function buildProductionDeck(abilityCounts: ReadonlyMap<string, number>): GameCard[] {
  const deck: GameCard[] = [];
  let seq = 0;
  for (const color of DECK_COLORS) {
    for (const number of DECK_NUMBERS) {
      for (let copy = 0; copy < DECK_COPIES; copy++) {
        deck.push({ id: `c_${seq++}`, color, number, abilityName: null });
      }
    }
  }
  const pool: string[] = [];
  for (const [name, count] of abilityCounts) {
    for (let i = 0; i < count; i++) pool.push(name);
  }
  shuffle(deck);
  shuffle(pool);
  for (const card of deck) {
    const name = pool.pop();
    if (!name) break;
    card.abilityName = name;
  }
  return deck;
}

/** `NormalDeck.csv` の定義（枚数つき）からアビリティ定義の配列を作る。 */
export function buildAbilityDefinitions(
  abilityCounts: ReadonlyMap<string, number>,
): AbilityDefinition[] {
  const definitions: AbilityDefinition[] = [];
  for (const name of abilityCounts.keys()) {
    const rule = ABILITY_RULES.find((r) => r.name === name);
    if (!rule) throw new Error(`未定義のアビリティです: ${name}`);
    definitions.push({
      name: rule.name,
      title: rule.name,
      canPlayRule: rule.canPlayRule,
      onPlayEffects: rule.onPlayEffects,
      traitEffects: rule.traitEffects,
    });
  }
  return definitions;
}

/** `Game.isPlayableCard` と同じ判定（私有メソッドなので同じ規則をここに写す）。 */
export function isCardPlayable(
  state: GameState,
  card: GameCard,
  abilitiesByName: ReadonlyMap<string, AbilityDefinition>,
): boolean {
  const top = state.discardPile[0] ?? null;
  const baseCanPlay = !top || top.color === card.color || top.number === card.number;
  const ability = card.abilityName ? (abilitiesByName.get(card.abilityName) ?? null) : null;
  const rule = ability?.canPlayRule ?? null;
  if (rule?.type === "never") return false;
  const ruleBase = rule?.type === "always" ? true : baseCanPlay;
  return canPlayWithTraits(ruleBase, ability?.traitEffects);
}

export type LegalPlay = {
  card: GameCard;
  options?: { targetCardId?: string; targetPlayerId?: string };
};

const NEEDS_CARD_TARGET = new Set([
  "discardOwnCard",
  "giveCardToTarget",
  "transformOwnCardAbility",
]);

/**
 * その手番で実際に `playCard` が例外なく通る手だけを返す。
 *
 * 対象が必要な効果（捨てる・渡す・変える）で手札に対象が残っていない場合は
 * **合法手から除外する**。除外しないと `playCard` が効果解決中に throw し、
 * 状態だけ進んだ不整合が残る（本番の 400 経路）。
 */
export function listLegalPlays(
  state: GameState,
  actorPlayerId: string,
  abilitiesByName: ReadonlyMap<string, AbilityDefinition>,
): LegalPlay[] {
  const hand = state.hands[actorPlayerId] ?? [];
  const plays: LegalPlay[] = [];

  for (const card of hand) {
    if (!isCardPlayable(state, card, abilitiesByName)) continue;

    const ability = card.abilityName ? (abilitiesByName.get(card.abilityName) ?? null) : null;
    const effects = ability?.onPlayEffects ?? [];
    const needsCardTarget = effects.some((effect) => NEEDS_CARD_TARGET.has(effect.type));
    const needsPlayerTarget = effects.some((effect) => effect.type === "giveCardToTarget");
    // copy は対象指定効果を複製しうるので、対象があれば渡して経路を通す
    const isCopy = ability?.name === "copy";

    const remaining = hand.filter((c) => c.id !== card.id);
    const options: { targetCardId?: string; targetPlayerId?: string } = {};

    if (needsCardTarget && remaining.length === 0) continue;
    if (needsCardTarget || (isCopy && remaining.length > 0)) {
      const target = pick(remaining);
      if (target) options.targetCardId = target.id;
    }

    if (needsPlayerTarget) {
      const targets = state.turnOrder.filter(
        (playerId) => playerId !== actorPlayerId && Array.isArray(state.hands[playerId]),
      );
      const target = pick(targets);
      if (!target) continue;
      options.targetPlayerId = target;
    } else if (isCopy && remaining.length > 0) {
      const targets = state.turnOrder.filter(
        (playerId) => playerId !== actorPlayerId && Array.isArray(state.hands[playerId]),
      );
      const target = pick(targets);
      if (target) options.targetPlayerId = target;
    }

    plays.push({
      card,
      ...(options.targetCardId || options.targetPlayerId ? { options } : {}),
    });
  }

  return plays;
}

/** 山札か捨て札が残っていて引けるか（`Game.canDrawAny` と同じ規則）。 */
export function canDrawAny(state: GameState): boolean {
  return state.deck.length > 0 || state.discardPile.length >= 2;
}

/** 手札合計 + 山札 + 捨て札。場は `discardPile[0]` なので捨て札に含まれる。 */
export function totalCardCount(state: GameState): number {
  let total = state.deck.length + state.discardPile.length;
  for (const hand of Object.values(state.hands)) total += hand.length;
  return total;
}

export function handCounts(state: GameState): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const playerId of state.turnOrder) {
    const hand = state.hands[playerId];
    counts[playerId] = Array.isArray(hand) ? hand.length : 0;
  }
  return counts;
}

/** 60 枚の多重集合（ID）を比較するための署名。 */
export function cardSignature(state: GameState): string {
  const ids: string[] = [];
  for (const hand of Object.values(state.hands)) for (const card of hand) ids.push(card.id);
  for (const card of state.deck) ids.push(card.id);
  for (const card of state.discardPile) ids.push(card.id);
  return ids.sort().join(",");
}

/**
 * カード保存則を検査する。`expected` は開始時の署名。
 * 戻り値が null なら異常なし。
 */
export function checkCardConservation(state: GameState, expectedSignature: string): string | null {
  const total = totalCardCount(state);
  if (total !== DECK_CARD_COUNT) {
    return `カード枚数が ${DECK_CARD_COUNT} ではありません: hands+deck+discard=${total}`;
  }
  const actual = cardSignature(state);
  if (actual !== expectedSignature) {
    const missing = expectedSignature.split(",").filter((id) => !actual.split(",").includes(id));
    const extra = actual.split(",").filter((id) => !expectedSignature.split(",").includes(id));
    return `カードの内訳が変わりました: 欠落=[${missing.join(",")}] 重複=[${extra.join(",")}]`;
  }
  return null;
}

/**
 * 手札 0 の判定。0 枚の人が居るなら決着していること、
 * 1 人なら winner が一致し、2 人以上なら draw であること。
 */
export function checkZeroHands(state: GameState): string | null {
  const counts = handCounts(state);
  const empty = state.turnOrder.filter((playerId) => {
    const hand = state.hands[playerId];
    return Array.isArray(hand) && hand.length === 0;
  });
  if (empty.length === 0) return null;

  if (state.status === "playing") {
    return `手札 0 枚のプレイヤーが居るのに status=playing です: [${empty.join(",")}]`;
  }
  if (empty.length === 1) {
    if (state.status !== "finished") {
      return `手札 0 枚が 1 人なのに status=${state.status} です: [${empty.join(",")}]`;
    }
    if (state.winnerPlayerId !== empty[0]) {
      return `winner が手札 0 枚の人と一致しません: winner=${state.winnerPlayerId} empty=${empty[0]}`;
    }
    return null;
  }
  if (state.status !== "draw") {
    return `手札 0 枚が ${empty.length} 人なのに status=${state.status} です`;
  }
  return null;
}

/** `win_checked` / `win_declined` の数を数える。 */
function countWinRows(rows: PlayLogRow[]): { checked: number; declined: number } {
  let checked = 0;
  let declined = 0;
  for (const row of rows) {
    if (row.type === "win_checked") checked += 1;
    if (row.type === "win_declined") declined += 1;
  }
  return { checked, declined };
}

function formatAction(action: AutoplayAction): string {
  const target =
    action.targetCardId || action.targetPlayerId
      ? ` target=${[action.targetCardId, action.targetPlayerId].filter(Boolean).join("->")}`
      : "";
  return `#${action.index} turn=${action.turnNumber} ${action.actorPlayerId} ${action.type}${action.cardId ? ` ${action.cardId}` : ""}${target} -> status=${action.statusAfter}`;
}

/** 失敗時の再現用に、直前の 10 手と状態を 1 つの文字列へまとめる。 */
export function formatFailureDump(result: AutoplayGameResult, anomaly: AutoplayAnomaly): string {
  const recent = result.actionsLog.slice(-10).map(formatAction).join("\n");
  return [
    `FAIL seed=${result.seed} players=${result.playerCount} action=${anomaly.actionIndex} turn=${anomaly.turnNumber} kind=${anomaly.kind}`,
    anomaly.message,
    anomaly.detail ? `detail: ${anomaly.detail}` : "",
    "last 10 actions:",
    recent.length > 0 ? recent : "(なし)",
    "state:",
    JSON.stringify(result.finalState, null, 2),
  ]
    .filter((line) => line.length > 0)
    .join("\n");
}

/**
 * 1 試合を最後まで自動で進める。異常が出た時点で打ち切り、その場の状態を返す。
 */
export function runAutoplayGame(options: AutoplayOptions): AutoplayGameResult {
  const maxActions = options.maxActions ?? DEFAULT_MAX_ACTIONS;
  const stallLimit = options.stallLimit ?? DEFAULT_STALL_LIMIT;
  const abilitiesByName = new Map(options.abilities.map((a) => [a.name, a]));

  const originalRandom = Math.random;
  const rng = createSeededRandom(options.seed);
  Math.random = rng;

  const actionsLog: AutoplayAction[] = [];
  const anomalies: AutoplayAnomaly[] = [];
  let nextSeq = 1;
  let state: GameState;

  const fail = (kind: AutoplayAnomalyKind, message: string, detail = "") => {
    const last = actionsLog.at(-1);
    anomalies.push({
      kind,
      message,
      actionIndex: last?.index ?? 0,
      turnNumber: last?.turnNumber ?? 0,
      detail,
    });
  };

  try {
    const deck = buildProductionDeck(options.abilityCounts);
    const players = Array.from({ length: options.playerCount }, (_, i) => ({
      playerId: `p${i + 1}`,
      displayName: `P${i + 1}`,
    }));
    const game = Game.from(makeInitialState({ players, deck }), options.abilities);
    state = game.getState();

    const expectedSignature = cardSignature(state);
    const initialTotal = totalCardCount(state);
    if (initialTotal !== DECK_CARD_COUNT) {
      fail(
        "card_conservation",
        `初期状態の枚数が ${DECK_CARD_COUNT} ではありません: ${initialTotal}`,
      );
      return finish(game.getState());
    }

    let sameTurnStreak = 0;
    let previousActor: string | null = null;

    for (let index = 1; index <= maxActions; index++) {
      state = game.getState();
      if (state.status !== "playing") break;

      game.startTurn();
      state = game.getState();
      if (state.status !== "playing") break;

      const actor = state.currentTurnPlayerId;
      const previousState = structuredClone(state);
      const turnBefore = state.turnNumber;

      let type: AutoplayAction["type"];
      let cardId: string | null = null;
      let abilityName: string | null = null;
      let targetCardId: string | null = null;
      let targetPlayerId: string | null = null;

      try {
        // 方針: 出せる札があれば出す → 出せないときだけ引く → それもできなければパス。
        //
        // 「毎ターン必ず引いてから出す」と、山札が捨て札を再利用する仕様のため
        // 手札枚数が減らず（引く1枚と出す1枚が相殺）、1,000 操作でも終わらない。
        // それは戦略の性質であってエンジンの進行不能ではないので、
        // 実際のプレイヤーと同じく「出せないときだけ引く」を既定にする。
        // （`drawFirst` を指定すると、その非終了を再現できる）
        const drawFirst = options.drawPolicy === "drawFirst";
        const legal = listLegalPlays(state, actor, abilitiesByName);
        const choice = drawFirst ? null : pick(legal);
        if (!drawFirst && choice) {
          type = "play";
          cardId = choice.card.id;
          abilityName = choice.card.abilityName ?? null;
          targetCardId = choice.options?.targetCardId ?? null;
          targetPlayerId = choice.options?.targetPlayerId ?? null;
          game.playCard(actor, choice.card.id, choice.options);
        } else if (!state.hasDrawnThisTurn && canDrawAny(state)) {
          type = "draw";
          game.draw(actor, 1);
        } else {
          const chosen = choice ?? pick(legal);
          if (chosen) {
            type = "play";
            cardId = chosen.card.id;
            abilityName = chosen.card.abilityName ?? null;
            targetCardId = chosen.options?.targetCardId ?? null;
            targetPlayerId = chosen.options?.targetPlayerId ?? null;
            game.playCard(actor, chosen.card.id, chosen.options);
          } else {
            type = "pass";
            game.pass(actor);
          }
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        fail("exception", `合法手を選んだのに例外が出ました: ${message}`, describeState(state));
        return finish(game.getState());
      }

      const next = game.getState();
      actionsLog.push({
        index,
        actorPlayerId: actor,
        type,
        cardId,
        abilityName,
        targetCardId,
        targetPlayerId,
        turnNumber: turnBefore,
        statusAfter: next.status,
        winReason: null,
        handCounts: handCounts(next),
        totalCards: totalCardCount(next),
      });

      // 1) カード保存則
      const conservation = checkCardConservation(next, expectedSignature);
      if (conservation) {
        fail("card_conservation", conservation, describeState(previousState));
        return finish(next);
      }

      // 3) 手番が進む
      // - pass: 必ず次の人へ
      // - draw: 引けたら同じ手番のまま（もう一度は引けない）、引けなければターンを飛ばす
      // - play: extraTurn 以外は必ず次の人へ
      const turnEnded = next.turnNumber > turnBefore;
      if (type === "pass" && !turnEnded) {
        fail(
          "turn_not_advanced",
          `pass なのに turnNumber が増えていません: ${turnBefore} -> ${next.turnNumber}`,
        );
        return finish(next);
      }
      if (type === "draw" && next.hasDrawnThisTurn === true && turnEnded) {
        fail(
          "turn_not_advanced",
          `引けたのに turnNumber が増えています: ${turnBefore} -> ${next.turnNumber}`,
        );
        return finish(next);
      }
      if (type === "draw" && next.hasDrawnThisTurn !== true && !turnEnded) {
        fail("turn_not_advanced", "引けなかったのにターンが送られていません");
        return finish(next);
      }
      if (type === "play" && turnEnded) {
        // 通常の手番進行。
        sameTurnStreak = 0;
      } else if (type === "play") {
        // extraTurn: 同じ人の手番が続くのは仕様。ただし連鎖には上限を置く。
        sameTurnStreak = previousActor === actor ? sameTurnStreak + 1 : 1;
        if (sameTurnStreak > stallLimit) {
          fail(
            "turn_stall",
            `同じ手番が ${stallLimit} 操作を超えて続いています（extraTurn の無限連鎖の疑い）`,
          );
          return finish(next);
        }
      }
      previousActor = actor;

      // 4/5) ログ整合（本番と同じ buildPlayLogs を通す）
      const intent =
        type === "play"
          ? {
              type: "play" as const,
              cardId: cardId ?? "",
              targetCardId,
              targetPlayerId,
            }
          : ({ type } as { type: "draw" | "pass" });
      let rows: PlayLogRow[];
      try {
        rows = buildPlayLogs({
          previousState,
          nextState: next,
          actorPlayerId: actor,
          intent,
          seqStart: nextSeq,
          actionId: `autoplay-${options.seed}-${index}`,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        fail("log_integrity", `ログ組み立てが例外になりました: ${message}`);
        return finish(next);
      }

      for (let i = 0; i < rows.length; i++) {
        const seq = rows[i]?.payload.seq;
        if (seq !== nextSeq + i) {
          fail(
            "log_integrity",
            `seq が連番ではありません: 期待=${nextSeq + i} 実際=${String(seq)}`,
          );
          return finish(next);
        }
      }
      if (type === "play") {
        const { checked, declined } = countWinRows(rows);
        if (checked + declined !== 1) {
          fail(
            "log_integrity",
            `play 1 回に対する win_checked/win_declined が ${checked + declined} 行です（期待 1）`,
          );
          return finish(next);
        }
        const winRow = rows.find((row) => row.type === "win_checked");
        if (winRow) {
          const record = actionsLog.at(-1);
          if (record) record.winReason = String(winRow.payload.reason ?? "");
        }
      }
      nextSeq += rows.length;

      // 6) 手札 0 の判定
      const zeroHandProblem = checkZeroHands(next);
      if (zeroHandProblem) {
        fail("zero_hand_not_finished", zeroHandProblem, describeState(next));
        return finish(next);
      }
    }

    state = game.getState();
    if (state.status === "playing") {
      fail(
        "unfinished",
        `${maxActions} 操作以内に決着しませんでした（status=playing, turn=${state.turnNumber}）`,
        describeState(state),
      );
    }
    return finish(state);
  } finally {
    Math.random = originalRandom;
  }

  function finish(finalState: GameState): AutoplayGameResult {
    return {
      seed: options.seed,
      playerCount: options.playerCount,
      status: finalState.status,
      winnerPlayerId: finalState.winnerPlayerId ?? null,
      drawReason: finalState.drawReason ?? null,
      actions: actionsLog.length,
      lastTurnNumber: finalState.turnNumber,
      actionsLog,
      anomalies,
      finalState,
    };
  }
}

function describeState(state: GameState): string {
  return JSON.stringify({
    status: state.status,
    turnNumber: state.turnNumber,
    currentTurnPlayerId: state.currentTurnPlayerId,
    direction: state.direction,
    deck: state.deck.length,
    discard: state.discardPile.length,
    hands: handCounts(state),
    stalledTurns: state.stalledTurns ?? 0,
  });
}
