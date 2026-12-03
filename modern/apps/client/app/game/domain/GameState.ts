import type { AbilityLogEvent } from "../abilities/AbilityTypes";
import type { AbilityName } from "../abilities/AbilityTypes";

export type CardColor = "red" | "green" | "blue" | "yellow";

export type GameCard = {
  id: string;
  color: CardColor;
  number: number;
  abilityName?: AbilityName | null;
};

export type TurnDirection = 1 | -1;
export type GameStatus = "playing" | "finished" | "draw";

/** 引き分けの理由。UI で文言を出し分けるために保持する。 */
export type DrawReason = "simultaneous" | "deadlock";

export type GameState = {
  version: 1;
  startedAt: string;
  players: Array<{ playerId: string; displayName: string }>;
  turnOrder: string[]; // playerId[]
  currentTurnPlayerId: string;
  direction: TurnDirection;
  deck: GameCard[];
  discardPile: GameCard[];
  hands: Record<string, GameCard[]>; // playerId -> cards
  appliedTraits: Record<string, number>; // key -> lastAppliedTurnNumber
  turnNumber: number;
  status: GameStatus;
  winnerPlayerId: string | null;
  /** status が "draw" のときの理由。 */
  drawReason?: DrawReason | null;
  /** 進捗の無いターンが連続した回数。デッドロック判定に使う。 */
  stalledTurns?: number;
  /** このターンに任意ドローを済ませたか。1 ターン 1 回の制限に使う。 */
  hasDrawnThisTurn?: boolean;
  /** 直近に退出したプレイヤー。残った人の画面に「〈名前〉が退出しました」を出すために持つ。 */
  lastLeft?: { playerId: string; displayName: string } | null;
  /**
   * 直近にパスしたプレイヤー。他の人の画面に「〈名前〉さんがパスしました」を出すために持つ。
   * `turnNumber` は「同じ人が続けてパスした」場合も通知を出し直せるようにするための識別子。
   */
  lastPassed?: { playerId: string; displayName: string; turnNumber: number } | null;
  /** 終了理由。`player_left` は退出による不戦勝（勝者は残ったプレイヤー）。 */
  finishReason?: "player_left" | null;
  /** 直近のプレイで解決したアビリティ（copy のスキップ理由を含む。ログ・UI 用）。 */
  lastAbilityEvents?: AbilityLogEvent[] | null;
  /** 直近のプレイの要約（ログの seq / 勝敗理由の再現用）。 */
  lastPlay?: {
    actorPlayerId: string;
    cardId: string;
    playedLastCard: boolean;
    handCountBefore: number;
    handCountAfterPlay: number;
  } | null;
};
