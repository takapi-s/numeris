import type React from "react";

type Tone = "neutral" | "accent" | "success" | "info" | "warning" | "danger";

/**
 * ピル地 + アクセント文字のバッジ（Figma §7）。
 * HOST / ERROR / EMPTY / DRAW / WIN / LOSE はすべてこの1種類で表現する。
 */
const tones: Record<Tone, string> = {
  neutral: "bg-table-pill text-table-accent",
  accent: "bg-table-accent text-table-accent-ink",
  success: "bg-table-pill text-table-accent",
  info: "bg-table-pill text-table-accent",
  warning: "bg-table-pill text-table-accent",
  danger: "bg-table-pill text-table-accent",
};

export function Badge({
  tone = "neutral",
  className = "",
  ...props
}: React.HTMLAttributes<HTMLSpanElement> & { tone?: Tone }) {
  return (
    <span
      {...props}
      className={`inline-flex items-center rounded-badge px-2.5 py-1 text-[10px] font-bold uppercase tracking-[0.08em] ${tones[tone]} ${className}`}
    />
  );
}
