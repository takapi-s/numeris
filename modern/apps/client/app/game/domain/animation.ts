/** 画面アニメーションの時間（ms）。テストとCSSの双方でこの値を使う。 */
export const ANIM = {
  /** 山札→手札へ飛ぶ。 */
  draw: 200,
  /** 飛翔の弧の高さ（px）。 */
  drawArc: 46,
  /** 飛翔中の傾き（度）。 */
  drawRotate: 8,
  /** 山札が沈む時間（scale 1 → 0.96 → 1）。 */
  deckPress: 200,
  /** 着地後に手札スロットが幅0から開く時間。 */
  slotExpand: 200,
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
  /** 配布後の表返しを1枚ずつずらす間隔。 */
  dealReveal: 40,
  /** 表返し1枚の長さ。 */
  dealFlip: 240,
  /** 配布で1枚が置かれるときの長さ。 */
  dealEnter: 140,
  /** 開始演出の総時間の上限（要件: 2.0秒以内）。 */
  startTotal: 2000,
  /** 開始演出の目標値（要件: 1.5秒以内）。 */
  startTarget: 1500,
} as const;

export type MotionPreference = "full" | "reduce";

export function motionPreference(reduced: boolean): MotionPreference {
  return reduced ? "reduce" : "full";
}

/** reduced-motion のときに実際に使う時間（即時＝0）。 */
export function durationFor(base: number, pref: MotionPreference): number {
  return pref === "reduce" ? 0 : base;
}

/** 画面上の矩形（getBoundingClientRect の必要な4値だけ）。 */
export type Rect = { x: number; y: number; width: number; height: number };

/** Web Animations API に渡すキーフレーム（transform のみ）。 */
export type FlightKeyframe = { offset: number; transform: string };

const px = (n: number): string => `${Math.round(n * 100) / 100}px`;
const deg = (n: number): string => `${Math.round(n * 100) / 100}deg`;
const sc = (n: number): string => `${Math.round(n * 1000) / 1000}`;

/**
 * 山札の一番上 → 手札の末尾スロットへ飛ぶ軌道。
 * from は山札のカード（84×120）、to は手札スロット（102×146）を想定し、
 * カードサイズの差は最後に scale で合わせる。translate と rotate だけで弧を描く。
 *
 * scale は要素の中心を基準に掛かるので、移動量は「左上の差」ではなく
 * 「中心の差」で出す（左上差分だと拡大ぶんだけ着地点がずれる）。
 */
export function drawFlight(
  from: Rect,
  to: Rect,
  options: { rotate?: number; lift?: number } = {},
): FlightKeyframe[] {
  const rotate = options.rotate ?? ANIM.drawRotate;
  const lift = options.lift ?? ANIM.drawArc;
  const dx = to.x + to.width / 2 - (from.x + from.width / 2);
  const dy = to.y + to.height / 2 - (from.y + from.height / 2);
  const endScale = from.width > 0 ? to.width / from.width : 1;
  const midScale = 1 + (endScale - 1) * 0.45;

  return [
    { offset: 0, transform: "translate(0px, 0px) rotate(0deg) scale(1)" },
    {
      offset: 0.45,
      transform: `translate(${px(dx / 2)}, ${px(dy / 2 - lift)}) rotate(${deg(
        rotate / 2,
      )}) scale(${sc(midScale)})`,
    },
    {
      offset: 1,
      transform: `translate(${px(dx)}, ${px(dy)}) rotate(0deg) scale(${sc(endScale)})`,
    },
  ];
}

/** 引くアニメの実時間（reduced-motion では0）。 */
export function drawDuration(pref: MotionPreference): number {
  return durationFor(ANIM.draw, pref);
}

/**
 * 配布の経過時間から、その時点で表になっている枚数。
 * 70ms ごとに1枚なので、t=0 は0枚、t=70 で1枚、… t=490 で7枚。
 */
export function dealtCountAt(elapsedMs: number, total: number): number {
  if (elapsedMs <= 0 || total <= 0) return 0;
  return Math.min(total, Math.floor(elapsedMs / ANIM.deal));
}

/** 配り終わってから、index 枚目の表返しが始まるまでの待ち時間。 */
export function revealDelayMs(total: number, index: number): number {
  return total * ANIM.deal + index * ANIM.dealReveal;
}

/** 開始演出（配布＋表返し）の総時間。1.5秒以内に収まること。 */
export function startSequenceMs(cardsPerPlayer: number, _players = 1): number {
  if (cardsPerPlayer <= 0) return 0;
  return cardsPerPlayer * ANIM.deal + (cardsPerPlayer - 1) * ANIM.dealReveal + ANIM.dealFlip;
}
