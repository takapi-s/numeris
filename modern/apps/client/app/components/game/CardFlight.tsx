import { useEffect, useRef } from "react";
import type { GameCard } from "../../game/domain/GameState";
import { ANIM, type Rect, flyCard } from "../../game/domain/animation";
import { PlayingCard } from "./PlayingCard";

/**
 * 飛翔の種類。data-testid は `<kind>-flight` になる。
 * - draw: 引く（山札 → 手札）
 * - deal: 開始配布（山札 → 手札スロット / 相手席）
 * - play: 自分の出札（手札 → 捨て札）
 * - opponent: 相手の出札（相手席 → 捨て札、着地で表を向く）
 * - opponentDraw: 相手が引いた（山札 → 相手席の伏せ札）
 */
export type FlightKind = "draw" | "deal" | "play" | "opponent" | "opponentDraw";

export type FlightSpec = {
  key: number;
  kind: FlightKind;
  from: Rect;
  to: Rect;
  /** 実時間（ms）。reduced-motion では 0 で、要素を出さずに即完了する。 */
  duration: number;
  rotate: number;
  arc: number;
  /** 表を向けて飛ばすカード。裏面だけの飛翔（引く・配布）では null。 */
  face: GameCard | null;
  /** 到着時に裏 → 表へフリップする（相手の出札）。 */
  flipAtLand: boolean;
  onDone: () => void;
};

/** 手札カードの基準幅（PlayingCard size="hand"）。飛翔体の中で等倍に戻すのに使う。 */
const HAND_CARD_WIDTH = 102;

const rectAttr = (r: Rect): string =>
  `${Math.round(r.x)},${Math.round(r.y)},${Math.round(r.width)},${Math.round(r.height)}`;

/** カードの裏面（山札と同じ意匠）。 */
function CardBack() {
  return (
    <div
      className="flex h-full w-full items-center justify-center"
      style={{
        background: "var(--color-card-back)",
        border: "1px solid var(--color-card-back-line)",
        borderRadius: 8,
      }}
    >
      <div
        className="flex items-center justify-center"
        style={{
          width: "88%",
          height: "92%",
          border: "1px solid var(--color-card-back-inset)",
          borderRadius: 5,
        }}
      >
        <span className="text-[23px] font-bold text-table-accent">T</span>
      </div>
    </div>
  );
}

/**
 * 飛翔体1枚。`position: fixed` のオーバーレイに置き、Web Animations API で
 * transform だけを動かす（left/top は動かさない）。起点・終点は
 * `data-flight-from` / `data-flight-to` に残すので、実測側が座標を突き合わせられる。
 */
export function CardFlight({ spec }: { spec: FlightSpec }) {
  const outerRef = useRef<HTMLDivElement | null>(null);
  const flipRef = useRef<HTMLDivElement | null>(null);
  const doneRef = useRef(false);

  useEffect(() => {
    const finish = () => {
      if (doneRef.current) return;
      doneRef.current = true;
      spec.onDone();
    };
    const el = outerRef.current;
    // reduced-motion（duration 0）ではアニメを1本も作らず、その場で完了する。
    if (!el || spec.duration <= 0) {
      finish();
      return;
    }
    const flight = el.animate(
      flyCard({ from: spec.from, to: spec.to, rotate: spec.rotate, arc: spec.arc }),
      { duration: spec.duration, easing: "ease-out", fill: "both" },
    );
    flight.onfinish = () => {
      const inner = flipRef.current;
      if (spec.flipAtLand && spec.face && inner) {
        // 到着してから表を向く（rotateY 180deg）。裏表は backface-visibility で分ける。
        const flip = inner.animate(
          [{ transform: "rotateY(0deg)" }, { transform: "rotateY(180deg)" }],
          { duration: ANIM.flipLand, easing: "ease-in-out", fill: "both" },
        );
        flip.onfinish = finish;
        return;
      }
      finish();
    };
    return () => {
      flight.cancel();
    };
    // spec は key ごとに作り直される（同じ key で中身は変わらない）。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [spec.key]);

  const scale = spec.from.width > 0 ? spec.from.width / HAND_CARD_WIDTH : 1;
  const faceEl = spec.face ? (
    <div
      style={{
        width: HAND_CARD_WIDTH,
        height: 146,
        transform: `scale(${scale})`,
        transformOrigin: "top left",
      }}
    >
      <PlayingCard card={spec.face} size="hand" />
    </div>
  ) : null;

  return (
    <div
      ref={outerRef}
      data-testid={`${spec.kind}-flight`}
      data-flight-kind={spec.kind}
      data-flight-key={spec.key}
      data-flight-from={rectAttr(spec.from)}
      data-flight-to={rectAttr(spec.to)}
      className="pointer-events-none fixed z-[70]"
      style={{
        left: spec.from.x,
        top: spec.from.y,
        width: spec.from.width,
        height: spec.from.height,
        perspective: 900,
      }}
    >
      {spec.flipAtLand ? (
        <div ref={flipRef} style={{ width: "100%", height: "100%", transformStyle: "preserve-3d" }}>
          <div style={{ position: "absolute", inset: 0, backfaceVisibility: "hidden" }}>
            <CardBack />
          </div>
          <div
            style={{
              position: "absolute",
              inset: 0,
              transform: "rotateY(180deg)",
              backfaceVisibility: "hidden",
            }}
          >
            {faceEl}
          </div>
        </div>
      ) : spec.kind === "play" && faceEl ? (
        faceEl
      ) : (
        <CardBack />
      )}
    </div>
  );
}
