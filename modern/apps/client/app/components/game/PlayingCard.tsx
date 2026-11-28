import type { GameCard } from "../../game/domain/GameState";

/** 重ね札の層。key に index を使わないための固定配列。 */
const STACK_LAYERS = ["back-0", "back-1", "back-2", "back-3"];

const COLOR_VAR: Record<string, string> = {
  red: "var(--color-card-red)",
  green: "var(--color-card-green)",
  blue: "var(--color-card-blue)",
  yellow: "var(--color-card-yellow)",
};

export type PlayingCardSize = "hand" | "discard" | "preview";

const SIZES: Record<
  PlayingCardSize,
  {
    width: number;
    height: number;
    pad: number;
    outer: string;
    inner: string;
    corner: string;
    center: string;
  }
> = {
  // 手札 102×146 r11（内側 92×136 r7）
  hand: {
    width: 102,
    height: 146,
    pad: 5,
    outer: "11px",
    inner: "7px",
    corner: "17px",
    center: "48px",
  },
  // 捨て札 92×132 r10（内側 82×122 r7）
  discard: {
    width: 92,
    height: 132,
    pad: 5,
    outer: "10px",
    inner: "7px",
    corner: "15px",
    center: "40px",
  },
  // 出そうとしているカード 62×88
  preview: {
    width: 62,
    height: 88,
    pad: 3,
    outer: "10px",
    inner: "7px",
    corner: "11px",
    center: "26px",
  },
};

/**
 * カード1枚。Figma §3 の寸法をそのまま使う。
 * 色は CSS 変数（トークン）だけを参照し、Hex は書かない。
 */
export function PlayingCard({
  card,
  size = "hand",
  abilityTitle = null,
  selected = false,
  disabled = false,
  onClick,
  testId,
}: {
  card: GameCard;
  size?: PlayingCardSize;
  abilityTitle?: string | null;
  selected?: boolean;
  disabled?: boolean;
  onClick?: () => void;
  testId?: string;
}) {
  const s = SIZES[size];
  const face = COLOR_VAR[card.color] ?? "var(--color-table-seat)";
  const interactive = typeof onClick === "function";
  const Tag = interactive ? "button" : "div";

  return (
    <Tag
      {...(interactive ? { type: "button" as const, onClick, disabled } : {})}
      data-testid={testId}
      aria-pressed={interactive ? selected : undefined}
      className={[
        "relative block shrink-0 text-left transition",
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
          className="relative flex h-full w-full items-center justify-center overflow-hidden"
          style={{ background: face, borderRadius: s.inner }}
        >
          <span
            className="absolute font-bold leading-none text-table-ink"
            style={{
              top: size === "preview" ? 4 : 7,
              left: size === "preview" ? 5 : 8,
              fontSize: s.corner,
            }}
          >
            {card.number}
          </span>
          <span
            className="absolute font-bold leading-none text-table-ink"
            style={{
              bottom: size === "preview" ? 4 : 7,
              right: size === "preview" ? 5 : 8,
              fontSize: s.corner,
            }}
          >
            {card.number}
          </span>
          <span className="font-bold leading-none text-table-ink" style={{ fontSize: s.center }}>
            {card.number}
          </span>
          {abilityTitle && size !== "preview" ? (
            <span className="absolute inset-x-0 bottom-1.5 truncate px-1 text-center text-[10px] font-medium text-table-ink">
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
