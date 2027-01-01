import { CardBackStack } from "./PlayingCard";

export type SeatPlacement = "top" | "side";

/**
 * 相手席。Figma §3 の「上・左/上・右 = 268×110」「左 = 194×176」「右 = 200×176」。
 * 手札はカードの列で並べず、枚数＋重ね札で表す（5人時に物理的に入らないため）。
 */
export function OpponentSeat({
  displayName,
  handCount,
  isTurn,
  placement,
  selectable = false,
  onSelect,
}: {
  displayName: string;
  handCount: number;
  isTurn: boolean;
  placement: SeatPlacement;
  selectable?: boolean;
  onSelect?: () => void;
}) {
  const size = placement === "top" ? { width: 268, height: 110 } : { width: 194, height: 176 };

  const ring = isTurn
    ? "border-2 border-table-accent"
    : selectable
      ? "border-2 border-dashed border-table-accent"
      : "border border-transparent";

  const Tag = selectable && onSelect ? "button" : "div";

  return (
    <Tag
      {...(selectable && onSelect ? { type: "button" as const, onClick: onSelect } : {})}
      data-testid="opponent-seat"
      className={`absolute flex flex-col items-center justify-center gap-1.5 rounded-list bg-table-panel/0 text-center ${selectable ? "cursor-pointer" : ""}`}
      style={{ ...size, ...(placement === "top" ? {} : {}) }}
    >
      <div
        className={`flex h-full w-full flex-col items-center justify-center gap-1.5 rounded-list bg-table-pill/60 px-3 ${ring}`}
      >
        {selectable ? (
          <span className="rounded-btn bg-table-accent px-2 py-0.5 text-[10px] font-bold text-table-accent-ink">
            選ぶ
          </span>
        ) : null}
        <p className="max-w-full truncate text-[16px] font-bold text-table-ink">{displayName}</p>
        <p className="text-[12px] font-medium text-table-ink-muted">手札 {handCount}枚</p>
        <CardBackStack
          width={placement === "top" ? 40 : 54}
          height={placement === "top" ? 58 : 78}
          testId="seat-cards"
        />
        {isTurn ? <span className="text-[11px] font-medium text-table-accent">手番</span> : null}
      </div>
    </Tag>
  );
}
