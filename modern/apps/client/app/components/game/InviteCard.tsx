import { useState } from "react";

/**
 * 待機室の招待カード（Figma §5）。
 * ROOM CODE ラベル + 6桁コード（Inter SemiBold 38px / letter-spacing 5px）+ コピー。
 */
export function InviteCard({ code }: { code: string }) {
  const [copied, setCopied] = useState(false);

  return (
    <div
      className="rounded-invite border border-table-border bg-table-pill px-6 py-6"
      data-testid="invite-card"
    >
      <p className="text-[12px] font-bold tracking-[0.06em] text-table-ink-muted">ROOM CODE</p>
      <p
        className="mt-3 select-all text-[38px] font-semibold leading-none tracking-[5px] text-table-ink"
        data-testid="room-code-value"
      >
        {code}
      </p>
      <button
        type="button"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(code);
            setCopied(true);
            window.setTimeout(() => setCopied(false), 2000);
          } catch {
            setCopied(false);
          }
        }}
        className="mt-6 h-12 w-full rounded-btn bg-table-surface text-[14px] font-bold text-table-accent hover:brightness-110"
      >
        {copied ? "コピーしました" : "コードをコピー"}
      </button>
      <p className="mt-3 text-[11px] leading-relaxed text-table-ink-muted [word-break:keep-all]">
        参加する人は
        <br />
        /rooms/{code}
        <br />
        を開いてください。
      </p>
    </div>
  );
}
