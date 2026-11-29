import { ANIM } from "./animation";

/**
 * 一度の状態更新で積む飛翔の上限。
 * 噴火（全員2枚）＋サイクロンなどが重なると 10 枚以上になることがあるので、
 * 上限を超えた分は飛ばさずにスロットを開く（連鎖で詰まらせない）。
 */
export const MAX_DRAW_FLIGHTS = 6;

export type HandDrawFlight = {
  /** 飛ばすカードの id。 */
  id: string;
  /** 着地先の手札スロット番号。 */
  index: number;
  /** 発車までの待ち（ms）。同時に積まず 70ms ずつずらす。 */
  delay: number;
};

export type HandDrawPlan = {
  flights: HandDrawFlight[];
  /** 飛ばさずにその場で見せるカード（reduced-motion・上限超過）。 */
  instant: string[];
  /** 手動ドローで消費した枚数（呼び出し側が保留カウンタから引く）。 */
  manualConsumed: number;
};

/**
 * 手札の増加分からドローの飛翔を組む。
 *
 * - 手動ドローは押した時点で既に飛翔を積んでいるので、その枚数ぶんは二重に積まない。
 * - reduced-motion では飛翔を積まず、`instant` として即時表示する。
 * - 同時に走る数が上限を超えたら、超えた分は `instant` に回す。
 */
export function planHandDrawFlights(input: {
  /** 新しく増えた手札 id（更新後の手札の並び順）。 */
  addedIds: string[];
  /** 更新後の手札全体（スロット位置を引くのに使う）。 */
  handIds: string[];
  /** 手動ドローで積んだ飛翔のうち、まだ状態に反映されていない枚数。 */
  manualPending: number;
  reducedMotion: boolean;
  /** いま飛んでいる飛翔の枚数。 */
  inFlight?: number;
  max?: number;
}): HandDrawPlan {
  const max = input.max ?? MAX_DRAW_FLIGHTS;
  const manualConsumed = Math.min(Math.max(0, input.manualPending), input.addedIds.length);
  const targets = input.addedIds.slice(manualConsumed);
  if (targets.length === 0) {
    return { flights: [], instant: [], manualConsumed };
  }
  if (input.reducedMotion) {
    return { flights: [], instant: targets, manualConsumed };
  }
  const room = Math.max(0, max - (input.inFlight ?? 0));
  const flying = targets.slice(0, room);
  const flights = flying.map((id, i) => ({
    id,
    index: Math.max(0, input.handIds.indexOf(id)),
    delay: i * ANIM.deal,
  }));
  return { flights, instant: targets.slice(room), manualConsumed };
}

/**
 * 相手の手札枚数の増分を検出する。
 * 初回（前回値が無い）は増加として扱わない（配布・初期表示で飛ばさない）。
 */
export function detectHandIncreases(
  prev: Record<string, number>,
  next: Record<string, number>,
): Array<{ playerId: string; added: number }> {
  return Object.keys(next)
    .filter((playerId) => {
      const before = prev[playerId];
      return before !== undefined && next[playerId] > before;
    })
    .map((playerId) => ({ playerId, added: next[playerId] - prev[playerId] }));
}

/**
 * 相手の手札増加から相手席への飛翔を組む（山札 → 相手席の伏せ札）。
 * 複数人のときは 1 枚ずつ順番に配る（round robin・70ms 間隔）。
 */
export function planOpponentDrawFlights(input: {
  increases: Array<{ playerId: string; added: number }>;
  reducedMotion: boolean;
  inFlight?: number;
  max?: number;
}): { flights: Array<{ playerId: string; delay: number }>; skipped: number } {
  const max = input.max ?? MAX_DRAW_FLIGHTS;
  const total = input.increases.reduce((n, inc) => n + inc.added, 0);
  if (total === 0) return { flights: [], skipped: 0 };
  if (input.reducedMotion) return { flights: [], skipped: total };
  const room = Math.max(0, max - (input.inFlight ?? 0));
  const flights: Array<{ playerId: string; delay: number }> = [];
  const rounds = Math.max(...input.increases.map((inc) => inc.added));
  for (let round = 0; round < rounds; round += 1) {
    for (const inc of input.increases) {
      if (round >= inc.added || flights.length >= room) continue;
      flights.push({ playerId: inc.playerId, delay: flights.length * ANIM.deal });
    }
  }
  return { flights, skipped: total - flights.length };
}
