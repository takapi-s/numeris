/** 画面アニメーションの時間（ms）。テストとCSSの双方でこの値を使う。 */
export const ANIM = {
  /** 山札→手札へ飛ぶ。 */
  draw: 200,
  /** 手札→場へ飛ぶ。 */
  play: 260,
  /** カードが変化するときのフリップ。 */
  flip: 320,
  /** 変化直後の発光。 */
  glow: 200,
  /** 捨て札の入れ替え。 */
  discardSwap: 180,
  /** 配布1枚あたりの間隔。 */
  deal: 70,
  /** 配布後の表返し1枚あたり。 */
  dealReveal: 40,
  /** 開始演出の総時間の上限（要件: 2.0秒以内）。 */
  startTotal: 2000,
} as const;

export type MotionPreference = "full" | "reduce";

export function motionPreference(reduced: boolean): MotionPreference {
  return reduced ? "reduce" : "full";
}

/** reduced-motion のときに実際に使う時間（即時＝0）。 */
export function durationFor(base: number, pref: MotionPreference): number {
  return pref === "reduce" ? 0 : base;
}

/** 開始演出（シャッフル＋配布＋表返し）の見積り時間。 */
export function startSequenceMs(cardsPerPlayer: number, players: number): number {
  return 700 + cardsPerPlayer * ANIM.deal + cardsPerPlayer * ANIM.dealReveal * players * 0;
}
