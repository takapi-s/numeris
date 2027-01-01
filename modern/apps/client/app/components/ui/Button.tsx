import type React from "react";

type Variant = "primary" | "secondary" | "ghost" | "quiet" | "danger";
type Size = "sm" | "md" | "lg";

const base =
  "inline-flex items-center justify-center font-medium transition disabled:cursor-not-allowed";

/** 色はトークンのみ。Figma に赤系のエラー色は無いので danger も accent で表現する。 */
const variants: Record<Variant, string> = {
  primary:
    "bg-table-accent text-table-accent-ink hover:brightness-106 disabled:bg-table-sunken disabled:text-table-ink-muted",
  secondary:
    "bg-table-bg text-table-ink border border-table-border hover:bg-table-pill disabled:text-table-ink-muted",
  ghost: "bg-transparent text-table-ink-muted hover:bg-table-pill hover:text-table-ink",
  quiet:
    "bg-table-sunken text-table-ink-muted border border-table-border cursor-not-allowed",
  danger:
    "bg-table-pill text-table-accent border border-table-border hover:bg-table-surface",
};

const sizes: Record<Size, string> = {
  sm: "h-9 rounded-btn px-3 text-[13px]",
  md: "h-11 rounded-btn px-4 text-[14px]",
  lg: "h-14 rounded-cta px-5 text-[15px]",
};

export function Button({
  variant = "secondary",
  size = "md",
  className = "",
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: Size }) {
  return <button {...props} className={`${base} ${variants[variant]} ${sizes[size]} ${className}`} />;
}
