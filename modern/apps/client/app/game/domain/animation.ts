/** 画面アニメーションの時間（ms）。テストとCSSの双方でこの値を使う。 */
export const ANIM = {
  /** 山札→手札へ飛ぶ。引く・開始配布で共用する。 */
  draw: 200,
  /** 飛翔の弧の高さ（px）。 */
  drawArc: 46,
  /** 飛翔中の傾き（度）。 */
  drawRotate: 8,
  /** 山札が沈む時間（scale 1 → 0.96 → 1）。 */
  deckPress: 200,
  /** 着地後に手札スロットが幅0から開く時間。 */
  slotExpand: 200,
  /** 手札→場（自分）／相手席→場（相手）へ飛ぶ。要件は 240ms。 */
  play: 240,
  /** 出札の弧の高さ（px）。 */
  playArc: 44,
  /** 出札の飛翔中の傾き（度）。要件は 8〜10度。 */
  playRotate: 9,
  /** 相手の出札が着地してから表を向くまでのフリップ。 */
  flipLand: 200,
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
  /** 手番が変わったときの手番バナーの強調（1回だけ点滅）。 */
  turnFlash: 900,
} as const;

/**
 * パス通知の表示時間（ms）。
 * 自分の「パスしました」は短く2秒、他の人の「〈名前〉さんがパスしました」は3〜6秒の範囲で5秒。
 */
export const PASS_NOTICE = {
  mine: 2000,
  others: 5000,
} as const;

/**
 * 手札スロット。手札パネル（幅 1344）の中央に、枚数ぶんの列を置く。
 * 配布・引くの飛翔先も同じ位置を使う。
 */
export const HAND_SLOT = {
  pitch: 86,
  top: 46,
  width: 102,
  height: 146,
  panelWidth: 1344,
} as const;

/** 手札 count 枚の列の左端。パネル中央に揃える。 */
export function handGroupLeft(count: number): number {
  const n = Math.max(1, count);
  const groupWidth = (n - 1) * HAND_SLOT.pitch + HAND_SLOT.width;
  return (HAND_SLOT.panelWidth - groupWidth) / 2;
}

/** index 番目の手札スロット。count は、そのとき並ぶ手札の枚数。 */
export function handSlotStageRect(index: number, count: number): Rect {
  return {
    x: handGroupLeft(count) + index * HAND_SLOT.pitch,
    y: HAND_SLOT.top,
    width: HAND_SLOT.width,
    height: HAND_SLOT.height,
  };
}

export type MotionPreference = "full" | "reduce";

export function motionPreference(reduced: boolean): MotionPreference {
  return reduced ? "reduce" : "full";
}

/** OS の reduced-motion 設定（SSR では false）。 */
export function prefersReducedMotion(): boolean {
  if (typeof window === "undefined") return false;
  return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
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

/** 飛翔の指定。配布・引く・出札（自分／相手）のすべてがこれを使う。 */
export type FlightInput = {
  from: Rect;
  to: Rect;
  /** 飛翔中の傾き（度）。 */
  rotate?: number;
  /** 弧の高さ（px）。 */
  arc?: number;
  /** 飛翔時間（ms）。着地点は時間に依存しないのでフレームには影響しない。 */
  duration?: number;
};

/**
 * カード1枚を from → to へ運ぶ transform のキーフレーム。
 *
 * scale は要素の中心を基準に掛かるので、移動量は「左上の差」ではなく
 * 「中心の差」で出す（左上差分だと拡大ぶんだけ着地点がずれる）。
 */
export function flyCard(input: FlightInput): FlightKeyframe[] {
  const { from, to } = input;
  const rotate = input.rotate ?? ANIM.drawRotate;
  const arc = input.arc ?? ANIM.drawArc;
  const dx = to.x + to.width / 2 - (from.x + from.width / 2);
  const dy = to.y + to.height / 2 - (from.y + from.height / 2);
  const endScale = from.width > 0 ? to.width / from.width : 1;
  const midScale = 1 + (endScale - 1) * 0.45;

  return [
    { offset: 0, transform: "translate(0px, 0px) rotate(0deg) scale(1)" },
    {
      offset: 0.45,
      transform: `translate(${px(dx / 2)}, ${px(dy / 2 - arc)}) rotate(${deg(
        rotate / 2,
      )}) scale(${sc(midScale)})`,
    },
    {
      offset: 1,
      transform: `translate(${px(dx)}, ${px(dy)}) rotate(0deg) scale(${sc(endScale)})`,
    },
  ];
}

/**
 * 山札の一番上 → 手札の末尾スロットへ飛ぶ軌道（引く・配布の既定値）。
 * from は山札のカード（84×120）、to は手札スロット（102×146）を想定し、
 * カードサイズの差は最後に scale で合わせる。translate と rotate だけで弧を描く。
 */
export function drawFlight(
  from: Rect,
  to: Rect,
  options: { rotate?: number; lift?: number } = {},
): FlightKeyframe[] {
  return flyCard({ from, to, rotate: options.rotate, arc: options.lift, duration: ANIM.draw });
}

/** 引くアニメの実時間（reduced-motion では0）。 */
export function drawDuration(pref: MotionPreference): number {
  return durationFor(ANIM.draw, pref);
}

/** 出札アニメの実時間（reduced-motion では0）。 */
export function playDuration(pref: MotionPreference): number {
  return durationFor(ANIM.play, pref);
}

/**
 * 配布の経過時間から、その時点で発車済みの枚数。
 * 70ms ごとに1枚発車するので、t=0 は0枚、t=70 で1枚、… t=490 で7枚。
 * 着地は発車の 200ms 後（着地枚数は `dealtLandingCountAt`）。
 */
export function dealtCountAt(elapsedMs: number, total: number): number {
  if (elapsedMs <= 0 || total <= 0) return 0;
  return Math.min(total, Math.floor(elapsedMs / ANIM.deal));
}

/** 配布の経過時間から、その時点で着地済み（スロットに残っている）枚数。 */
export function dealtLandingCountAt(elapsedMs: number, total: number): number {
  if (elapsedMs < ANIM.draw || total <= 0) return 0;
  return Math.min(total, Math.floor((elapsedMs - ANIM.draw) / ANIM.deal) + 1);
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

/**
 * 配布（自分の手札 total 枚を 70ms 間隔で1枚ずつ飛ばす）の総時間。
 * 最後の1枚の発車が total*70、その着地が +200ms。
 */
export function dealTotalMs(total: number): number {
  if (total <= 0) return 0;
  return total * ANIM.deal + ANIM.draw;
}
