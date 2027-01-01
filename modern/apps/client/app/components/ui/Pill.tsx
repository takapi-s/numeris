import type React from "react";

type Tone = "accent" | "panel" | "quiet";

const tones: Record<Tone, string> = {
  accent: "bg-table-accent text-table-accent-ink",
  panel: "bg-table-pill text-table-ink-muted",
  quiet: "bg-table-sunken text-table-ink-muted border border-table-border",
};

/** 34px のピル（手番・ルーム識別）。Figma §7。 */
export function Pill({
  tone = "panel",
  className = "",
  ...props
}: React.HTMLAttributes<HTMLSpanElement> & { tone?: Tone }) {
  return (
    <span
      {...props}
      className={`inline-flex h-[34px] items-center justify-center rounded-pill px-4 text-[12px] font-medium ${tones[tone]} ${className}`}
    />
  );
}
