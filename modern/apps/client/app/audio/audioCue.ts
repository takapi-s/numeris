/**
 * ゲーム状態の差分から「鳴らすべき音」を導く純粋関数。
 *
 * - 副作用なし・DOM / Web Audio 参照なし（vitest の node 環境で動く）
 * - 再生は `AudioPort`（次段）が担当し、ここは id の配列を返すだけ
 * - 相手の操作では自分の音は鳴らさない（`handCount` は自分の手札のみ）
 */

export type AudioCueID = "deal" | "draw" | "play" | "ability" | "win" | "lose" | "error";

/** 直近のイベント種別。サーバーが返す `lastEvent` 相当を最小限で表す。 */
export type GameEventKind = "none" | "draw" | "play" | "ability" | "pass" | "error";

/** 音の判定に必要な最小限のスナップショット。既存の Game 型には依存しない。 */
export type GameAudioSnapshot = {
  /** 視聴者（自分）の playerId。 */
  selfPlayerId: string;
  /** 自分の手札枚数（相手の手札は含めない → 相手のドローでは鳴らない）。 */
  handCount: number;
  /** 山札の残数。 */
  deckCount: number;
  /** 場の一番上のカード id（無ければ null）。 */
  discardPileId: string | null;
  /** 手番のプレイヤー id。 */
  turnPlayerId: string | null;
  /** 自分が手番か。 */
  isSelfTurn: boolean;
  /** 勝者が確定していればその playerId。 */
  winnerPlayerId: string | null;
  /** 手番番号（`extraTurn` では増えない）。 */
  turnNumber: number;
  /** 直近のイベント種別。 */
  lastEvent: GameEventKind;
};

export type AudioCue = { id: AudioCueID; at: number };

export type DeriveOptions = {
  /** 不正操作（intent の失敗）を鳴らす。スナップショットからは導かない（冪等のため）。 */
  error?: boolean;
};

/**
 * 直前と現在のスナップショットを比較して、鳴らす音を順序付きで返す。
 *
 * 順序は `ability` / `play` → `draw`（増えた枚数だけ）→ `win` / `lose` → `error`。
 * `at` は配列内で昇順（単調増加）。
 */
export function deriveAudioCues(
  prev: GameAudioSnapshot | null,
  next: GameAudioSnapshot,
  options: DeriveOptions = {},
): AudioCue[] {
  const cues: AudioCueID[] = [];

  // 初回は配布音のみ（他の音は鳴らさない）。
  if (prev === null) {
    cues.push("deal");
    return withIndex(cues);
  }

  // 場が変わった / 手番が進んだ ことを「操作が起きた」の判定に使う。
  const discardChanged = prev.discardPileId !== next.discardPileId;
  const turnAdvanced = prev.turnNumber !== next.turnNumber;
  const eventHappened = discardChanged || turnAdvanced;

  // ability と play が同時なら ability のみ。
  if (eventHappened && next.lastEvent === "ability") {
    cues.push("ability");
  } else if (discardChanged) {
    cues.push("play");
  }

  // 自分の手札が増えた枚数だけ。減った（出した）ときは鳴らさない。
  const drawn = next.handCount - prev.handCount;
  for (let i = 0; i < drawn; i += 1) cues.push("draw");

  // 勝敗は勝者が「変わった」ときだけ 1 回。
  if (next.winnerPlayerId !== null && next.winnerPlayerId !== prev.winnerPlayerId) {
    cues.push(next.winnerPlayerId === next.selfPlayerId ? "win" : "lose");
  }

  // 不正操作は引数でのみ受け取る（同じ状態を 2 回渡しても再発火しない）。
  if (options.error) cues.push("error");

  return withIndex(cues);
}

function withIndex(ids: AudioCueID[]): AudioCue[] {
  return ids.map((id, at) => ({ id, at }));
}
