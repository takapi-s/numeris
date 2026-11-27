import type React from "react";

export function Input({
  className = "",
  ...props
}: React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      {...props}
      className={`h-12 w-full rounded-btn border border-table-border bg-table-surface px-4 text-[15px] text-table-ink placeholder:text-table-ink-muted focus:border-table-accent ${className}`}
    />
  );
}
