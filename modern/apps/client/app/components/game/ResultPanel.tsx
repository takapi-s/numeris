import type { GameResultView } from "../../game/domain/gameResult";

/**
 * 勝敗パネル（Figma §8）。
 * 引き分けは理由（同時上がり／デッドロック）で見出しと説明文を変え、勝者は出さない。
 */
export function ResultPanel({
  result,
  wins,
  onBackToRoom,
}: {
  result: GameResultView;
  /** 見ている人の通算勝利数（未取得なら非表示）。 */
  wins?: number | null;
  onBackToRoom?: () => void;
}) {
  const badgeLabel = result.badge === "NOT_STARTED" ? "READY" : result.badge;

  return (
    <div
      className="absolute inset-0 z-40 flex items-center justify-center"
      style={{ background: "rgba(11, 26, 23, 0.82)" }}
      data-testid="result-panel"
    >
      <div className="w-[960px] rounded-panel border border-table-border bg-table-panel px-12 py-10">
        <div className="flex items-start justify-between gap-6">
          <div className="min-w-0">
            <span className="inline-flex items-center rounded-badge bg-table-pill px-3 py-1.5 text-[10px] font-bold tracking-[0.1em] text-table-accent">
              {badgeLabel}
            </span>
            <h2 className="mt-4 text-[32px] font-bold leading-[1.5] text-table-ink">
              {result.headline ?? "対戦の結果"}
            </h2>
            <p className="mt-3 max-w-[620px] text-[14px] leading-relaxed text-table-ink-muted">
              {result.detail}
            </p>
          </div>
        </div>

        {result.drawReason ? (
          <p
            className="mt-6 rounded-list border border-table-border bg-table-pill px-5 py-4 text-[13px] text-table-ink"
            data-testid="draw-reason-text"
          >
            {result.drawReason === "simultaneous"
              ? "理由: 同時上がり（複数人が同じタイミングで手札0枚）"
              : "理由: デッドロック（全員が出せず、山札も捨て札も空）"}
          </p>
        ) : null}

        <p className="mt-6 text-[13px] leading-relaxed text-table-ink-muted">
          {result.nextAction ?? "ルームに戻って次の対戦を始めてください。"}
        </p>
        {typeof wins === "number" ? (
          <p
            className="mt-3 inline-flex items-center rounded-badge bg-table-pill px-3 py-1.5 text-[12px] font-bold text-table-accent"
            data-testid="my-wins"
          >
            {`あなたの通算 勝利 ${wins}`}
          </p>
        ) : null}
        <p className="mt-2 block text-[11px] text-table-ink-muted">
          山札が尽きただけでは終わりません。引き分けは「同時上がり」か「デッドロック」の2つだけです。
        </p>

        {onBackToRoom ? (
          <button
            type="button"
            onClick={onBackToRoom}
            className="mt-8 h-[56px] w-[238px] rounded-cta bg-table-accent text-[15px] font-bold text-table-accent-ink hover:brightness-105"
          >
            ルームに戻る
          </button>
        ) : null}
      </div>
    </div>
  );
}
