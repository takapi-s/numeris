/** 手札スケルトンのスロット。key に index を使わないための固定配列。 */
const SKELETON_HAND = ["h1", "h2", "h3", "h4", "h5", "h6", "h7"];

/**
 * 卓のスケルトン（Figma §7）。実物と同じ寸法で置き、レイアウトのガタつきを出さない。
 */
export function GameTableSkeleton() {
  return (
    <div
      className="absolute inset-0 z-50"
      style={{ background: "rgba(11, 26, 23, 0.7)" }}
      data-testid="table-skeleton"
      aria-busy="true"
    >
      <div className="absolute" style={{ left: 396, top: 0, width: 268, height: 110 }}>
        <div className="h-full w-full rounded-list bg-table-sunken" />
      </div>
      <div className="absolute" style={{ left: 680, top: 0, width: 268, height: 110 }}>
        <div className="h-full w-full rounded-list bg-table-sunken" />
      </div>
      <div
        className="absolute"
        style={{
          left: 250,
          top: 22,
          width: 844,
          height: 342,
          background: "var(--color-table-sunken)",
          borderRadius: 171,
        }}
      />
      <div className="absolute" style={{ left: 541, top: 120 }}>
        <div className="h-[120px] w-[84px] rounded-card bg-table-seat" />
      </div>
      <div className="absolute" style={{ left: 709, top: 112 }}>
        <div className="h-[132px] w-[92px] rounded-card-out bg-table-seat" />
      </div>
      <div
        className="absolute"
        style={{
          left: (1344 - (7 * 102 + 6 * 12)) / 2,
          top: 662,
          display: "flex",
          gap: 12,
        }}
      >
        {SKELETON_HAND.map((slot) => (
          <div key={slot} className="h-[146px] w-[102px] rounded-btn bg-table-sunken" />
        ))}
      </div>
    </div>
  );
}
