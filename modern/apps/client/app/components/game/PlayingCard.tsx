import { useState } from "react";
import type { GameCard } from "../../game/domain/GameState";

const COLOR_VAR: Record<string, string> = {
  red: "var(--color-card-red)",
  green: "var(--color-card-green)",
  blue: "var(--color-card-blue)",
  yellow: "var(--color-card-yellow)",
};

/** 重ね札の層。key に index を使わないための固定配列。 */
const STACK_LAYERS = ["back-0", "back-1", "back-2", "back-3"];

export type PlayingCardSize = "hand" | "discard" | "preview";

type CardGeometry = {
  width: number;
  height: number;
  pad: number;
  outer: string;
  inner: string;
  /** 左上の角数字。 */
  cornerTop: { size: number; left: number; top: number };
  /** 右下の角数字。 */
  cornerBottom: { size: number; right: number; bottom: number };
  /** 中央の大きな数字。挿絵の領域を空けるため 48 -> 36。 */
  center: { size: number; left: number; top: number };
  /** 挿絵（面基準の座標）。 */
  illust: { size: number; left: number; top: number };
  /** 効果名。 */
  ability: { size: number; left: number; bottom: number; maxWidth: number };
};

/**
 * カードの実寸（Figma 案②）。
 * 手札 102×146 が正で、捨て札・プレビューは同じ比率で縮小した値。
 */
const SIZES: Record<PlayingCardSize, CardGeometry> = {
  hand: {
    width: 102,
    height: 146,
    pad: 5,
    outer: "11px",
    inner: "7px",
    cornerTop: { size: 17, left: 9, top: 3 },
    cornerBottom: { size: 15, right: 8, bottom: 7 },
    center: { size: 36, left: 32, top: 24 },
    illust: { size: 44, left: 24, top: 64 },
    ability: { size: 12, left: 8, bottom: 6, maxWidth: 64 },
  },
  discard: {
    width: 92,
    height: 132,
    pad: 5,
    outer: "10px",
    inner: "7px",
    cornerTop: { size: 15, left: 8, top: 3 },
    cornerBottom: { size: 13, right: 7, bottom: 6 },
    center: { size: 32, left: 28, top: 21 },
    illust: { size: 40, left: 21, top: 57 },
    ability: { size: 11, left: 7, bottom: 5, maxWidth: 56 },
  },
  preview: {
    width: 62,
    height: 88,
    pad: 3,
    outer: "10px",
    inner: "7px",
    cornerTop: { size: 11, left: 6, top: 2 },
    cornerBottom: { size: 10, right: 5, bottom: 4 },
    center: { size: 22, left: 20, top: 12 },
    illust: { size: 26, left: 15, top: 38 },
    ability: { size: 8, left: 5, bottom: 3, maxWidth: 40 },
  },
};

/**
 * カード1枚。Figma 案②の寸法をそのまま使う。
 * 色は CSS 変数（トークン）だけを参照し、Hex は書かない。
 */
export function PlayingCard({
  card,
  size = "hand",
  abilityTitle = null,
  description = null,
  selected = false,
  disabled = false,
  onClick,
  testId,
}: {
  card: GameCard;
  size?: PlayingCardSize;
  abilityTitle?: string | null;
  /** 効果の1行説明。ホバー・フォーカスで出す（カード面には出さない）。 */
  description?: string | null;
  selected?: boolean;
  disabled?: boolean;
  onClick?: () => void;
  testId?: string;
}) {
  const [tipOpen, setTipOpen] = useState(false);
  const s = SIZES[size];
  const face = COLOR_VAR[card.color] ?? "var(--color-table-seat)";
  const interactive = typeof onClick === "function";
  const Tag = interactive ? "button" : "div";
  const illustration = card.abilityName ? `/illust/${card.abilityName}.png` : null;
  const tipId = `card-tip-${String(card.id).replace(/[^a-zA-Z0-9_-]/g, "")}`;

  return (
    <Tag
      {...(interactive ? { type: "button" as const, onClick, disabled } : {})}
      data-testid={testId}
      aria-pressed={interactive ? selected : undefined}
      aria-describedby={description ? tipId : undefined}
      tabIndex={interactive ? undefined : 0}
      onMouseEnter={() => description && setTipOpen(true)}
      onMouseLeave={() => setTipOpen(false)}
      onFocus={() => description && setTipOpen(true)}
      onBlur={() => setTipOpen(false)}
      className={[
        "group relative block shrink-0 text-left transition",
        interactive && !disabled ? "cursor-pointer hover:brightness-105" : "",
        disabled ? "cursor-not-allowed opacity-50" : "",
      ].join(" ")}
      style={{ width: s.width, height: s.height }}
    >
      <div
        className="h-full w-full"
        style={{ background: "var(--color-table-ink)", borderRadius: s.outer, padding: s.pad }}
      >
        <div
          className="relative h-full w-full overflow-hidden"
          style={{ background: face, borderRadius: s.inner }}
        >
          <span
            className="absolute font-bold leading-none text-table-ink"
            style={{ left: s.cornerTop.left, top: s.cornerTop.top, fontSize: s.cornerTop.size }}
          >
            {card.number}
          </span>

          <span
            className="absolute font-bold leading-none text-table-ink"
            style={{
              right: s.cornerBottom.right,
              bottom: s.cornerBottom.bottom,
              fontSize: s.cornerBottom.size,
            }}
          >
            {card.number}
          </span>

          <span
            className="absolute font-bold leading-[1] text-table-ink"
            style={{ left: s.center.left, top: s.center.top, fontSize: s.center.size }}
          >
            {card.number}
          </span>

          {illustration ? (
            <img
              src={illustration}
              width={s.illust.size}
              height={s.illust.size}
              alt=""
              aria-hidden="true"
              className="absolute select-none"
              style={{ left: s.illust.left, top: s.illust.top }}
            />
          ) : null}

          {abilityTitle ? (
            <span
              className="absolute truncate font-bold leading-tight text-table-ink"
              style={{
                left: s.ability.left,
                bottom: s.ability.bottom,
                maxWidth: s.ability.maxWidth,
                fontSize: s.ability.size,
              }}
            >
              {abilityTitle}
            </span>
          ) : null}
        </div>
      </div>
      {selected ? (
        <span className="absolute -top-7 left-1/2 inline-flex h-[22px] -translate-x-1/2 items-center rounded-btn bg-table-accent px-2 text-[10px] font-bold text-table-accent-ink">
          選択中
        </span>
      ) : null}
      {description ? (
        <span
          id={tipId}
          role="tooltip"
          className={[
            "pointer-events-none absolute left-0 z-50 w-[190px] rounded-btn border border-table-border bg-table-pill px-2 py-1.5 text-[11px] font-medium leading-snug text-table-ink shadow-lg",
            tipOpen ? "block" : "hidden",
          ].join(" ")}
          style={{ bottom: "calc(100% + 8px)" }}
        >
          {description}
        </span>
      ) : null}
    </Tag>
  );
}

/** 相手の手札を表す重ね札（枚数は文字で出すので、ここは固定の2枚重ね）。 */
export function CardBackStack({
  width = 40,
  height = 58,
  count = 2,
}: {
  width?: number;
  height?: number;
  count?: number;
}) {
  return (
    <div className="relative" style={{ width, height }}>
      {STACK_LAYERS.slice(0, count).map((layer, i) => (
        <div
          key={layer}
          className="absolute flex items-center justify-center"
          style={{
            width,
            height,
            left: i * 3,
            top: i * -3,
            background: "var(--color-card-back)",
            border: "1px solid var(--color-card-back-line)",
            borderRadius: 8,
          }}
        >
          <div
            className="flex items-center justify-center"
            style={{
              width: width - 10,
              height: height - 10,
              border: "1px solid var(--color-card-back-inset)",
              borderRadius: 5,
            }}
          >
            <span className="text-[13px] font-bold text-table-accent">T</span>
          </div>
        </div>
      ))}
    </div>
  );
}
