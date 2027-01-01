import { useState } from "react";
import type { GameCard } from "../../game/domain/GameState";
import { colorLabel } from "../../game/domain/handView";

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
  /** 数字の隣に置く色名（赤／緑／青）。数字より小さくして同じ行に並べる。 */
  colorTag: { size: number; gap: number };
  /** 挿絵（面基準の座標）。top は効果名と干渉しない固定値。 */
  illust: { size: number; left: number; top: number };
  /** 効果名。 */
  ability: { size: number; left: number; bottom: number; maxWidth: number };
  /** 出せる札に付けるバッジの文字サイズ。 */
  badge: { size: number };
};

/**
 * カードの実寸（中央数字なし案 = C' 確定）。
 * 手札 102×146 が正で、捨て札・プレビューは同じ比率で縮小した値。
 * 効果名は 12px が上限（14px は5枚重ねで欠け、16px は面からはみ出す）、
 * 挿絵は 64px が実用上限（68px で余白 8px、72px で数字と横並び）。
 */
const SIZES: Record<PlayingCardSize, CardGeometry> = {
  hand: {
    width: 102,
    height: 146,
    pad: 5,
    outer: "11px",
    inner: "7px",
    cornerTop: { size: 18, left: 9, top: 3 },
    colorTag: { size: 11, gap: 3 },
    illust: { size: 64, left: 14, top: 37 },
    ability: { size: 12, left: 8, bottom: 6, maxWidth: 76 },
    badge: { size: 9 },
  },
  discard: {
    width: 92,
    height: 132,
    pad: 5,
    outer: "10px",
    inner: "7px",
    cornerTop: { size: 15, left: 8, top: 3 },
    colorTag: { size: 10, gap: 3 },
    illust: { size: 57, left: 12, top: 34 },
    ability: { size: 11, left: 7, bottom: 5, maxWidth: 68 },
    badge: { size: 8 },
  },
  preview: {
    width: 62,
    height: 88,
    pad: 3,
    outer: "10px",
    inner: "7px",
    cornerTop: { size: 11, left: 6, top: 2 },
    colorTag: { size: 8, gap: 2 },
    illust: { size: 39, left: 9, top: 23 },
    ability: { size: 8, left: 5, bottom: 3, maxWidth: 46 },
    badge: { size: 7 },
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
  playableBadge = false,
  onClick,
  onDoubleClick,
  className = "",
  testId,
}: {
  card: GameCard;
  size?: PlayingCardSize;
  abilityTitle?: string | null;
  /** 効果の1行説明。ホバー・フォーカスで出す（カード面には出さない）。 */
  description?: string | null;
  selected?: boolean;
  disabled?: boolean;
  /** 出せる札に「✓ 出せる」を出す（手札だけ）。 */
  playableBadge?: boolean;
  onClick?: () => void;
  onDoubleClick?: () => void;
  className?: string;
  testId?: string;
}) {
  const [tipOpen, setTipOpen] = useState(false);
  const s = SIZES[size];
  const face = COLOR_VAR[card.color] ?? "var(--color-table-seat)";
  const interactive = typeof onClick === "function";
  const Tag = interactive ? "button" : "div";
  const illustration = card.abilityName ? `/illust/${card.abilityName}.png` : null;
  const tipId = `tip-${card.id}`;

  return (
    <Tag
      {...(interactive
        ? {
            type: "button" as const,
            // 出せないカードも「フォーカスで理由を読める」ようにするため、
            // ネイティブの disabled は付けない（disabled 要素はフォーカスできない）。
            onClick: disabled ? undefined : onClick,
            onDoubleClick: disabled ? undefined : onDoubleClick,
          }
        : onDoubleClick
          ? { onDoubleClick }
          : {})}
      data-testid={testId}
      data-playable={playableBadge ? "true" : undefined}
      data-card-playable={playableBadge ? "true" : undefined}
      aria-pressed={interactive ? selected : undefined}
      aria-disabled={interactive && disabled ? true : undefined}
      aria-describedby={description ? tipId : undefined}
      tabIndex={interactive ? undefined : 0}
      onMouseEnter={() => description && setTipOpen(true)}
      onMouseLeave={() => setTipOpen(false)}
      onFocus={() => description && setTipOpen(true)}
      onBlur={() => setTipOpen(false)}
      className={[
        "group relative block shrink-0 text-left transition",
        className,
        "focus-visible:outline-[3px] focus-visible:outline-table-accent focus-visible:outline-offset-2",
        // 出せない札も文字の明度は落とさない（地色と文字のコントラストを保つ）。
        // 区別は「出せる札の ✓ 表示とアクセント枠」で付ける。
        interactive && !disabled ? "cursor-pointer hover:brightness-105" : "",
        interactive && disabled ? "cursor-not-allowed" : "",
      ].join(" ")}
      style={{ width: s.width, height: s.height }}
    >
      <div
        className={[
          "h-full w-full transition-[transform,box-shadow] duration-150",
          tipOpen ? "-translate-y-3 shadow-lift" : "",
        ].join(" ")}
        style={{ background: "var(--color-card-ink)", borderRadius: s.outer, padding: s.pad }}
      >
        <div
          className="relative h-full w-full overflow-hidden"
          style={{ background: face, borderRadius: s.inner }}
        >
          {/* 数字の隣に色名を固定表示する（色だけで判別させない）。 */}
          <span
            className="absolute flex items-baseline font-bold leading-none text-card-ink"
            style={{ left: s.cornerTop.left, top: s.cornerTop.top, gap: s.colorTag.gap }}
          >
            <span style={{ fontSize: s.cornerTop.size }}>{card.number}</span>
            <span style={{ fontSize: s.colorTag.size }} data-testid="card-color-label">
              {colorLabel(card.color)}
            </span>
          </span>

          {/* 出せる札の合図。手札は右端が次の札に隠れるので、左下の見える側へ置く。 */}
          {playableBadge ? (
            <span
              className="absolute rounded-chip bg-table-bg/90 px-[4px] py-[1px] font-bold leading-none text-table-accent"
              style={{ left: 6, top: size === "hand" ? 24 : 20, fontSize: s.badge.size }}
              data-testid="card-playable-badge"
            >
              出せる
            </span>
          ) : null}

          {illustration ? (
            <img
              src={illustration}
              width={s.illust.size}
              height={s.illust.size}
              alt=""
              aria-hidden="true"
              draggable={false}
              className="absolute select-none"
              style={{ left: s.illust.left, top: s.illust.top }}
            />
          ) : null}

          {abilityTitle ? (
            <span
              className="absolute truncate font-bold leading-tight text-card-ink"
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
            // 閉じているときは sr-only。display:none にすると aria-describedby の
            // 参照先が読み上げから消えるため、視覚だけ隠す。
            tipOpen
              ? "pointer-events-none absolute left-0 z-50 w-max max-w-[280px] whitespace-nowrap rounded-badge border border-table-tip-line bg-table-surface px-[13px] py-2 text-[12px] font-medium leading-snug text-table-ink shadow-lg"
              : "sr-only",
          ].join(" ")}
          style={tipOpen ? { bottom: "calc(100% + 20px)" } : undefined}
        >
          {description}
          {tipOpen ? (
            <span
              aria-hidden="true"
              className="absolute -bottom-[6px] left-[18px] h-[11px] w-[11px] rotate-45 border-b border-r border-table-tip-line bg-table-surface"
            />
          ) : null}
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
  testId,
}: {
  width?: number;
  height?: number;
  count?: number;
  testId?: string;
}) {
  return (
    <div className="relative" style={{ width, height }} data-testid={testId}>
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
            <span className="text-[13px] font-bold text-card-ink">T</span>
          </div>
        </div>
      ))}
    </div>
  );
}
