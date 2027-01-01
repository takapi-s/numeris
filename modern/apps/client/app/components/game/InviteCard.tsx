import { useState } from "react";

/**
 * 待機室の招待カード（Figma §5）。
 * ROOM CODE ラベル + 6桁コード（Inter SemiBold 38px / letter-spacing 5px）+ コピー。
 */
export function InviteCard({ code }: { code: string }) {
  const [copied, setCopied] = useState(false);

  return (
    <div
      className="border-y border-table-border py-5"
      data-testid="invite-card"
    >
      <p className="text-[12px] text-table-ink-muted">招待コード</p>
      <p
        className="mt-2 select-all font-display text-[40px] leading-none tracking-[0.18em] text-table-ink"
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
        className="mt-4 text-[13px] text-table-ink underline decoration-table-border underline-offset-4 hover:decoration-table-ink"
      >
        {copied ? "コピーしました" : "コードをコピー"}
      </button>
      <p className="mt-3 text-[12px] leading-relaxed text-table-ink-muted">
        参加する人は /rooms/{code} を開くか、ロビーでこのコードを入れます。
      </p>
    </div>
  );
}
