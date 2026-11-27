import type React from "react";

export function Card({
  className = "",
  ...props
}: React.HTMLAttributes<HTMLDivElement> & { className?: string }) {
  return (
    <div
      {...props}
      className={`rounded-panel border border-table-border bg-table-panel ${className}`}
    />
  );
}

export function CardHeader({
  className = "",
  ...props
}: React.HTMLAttributes<HTMLDivElement> & { className?: string }) {
  return <div {...props} className={`px-6 pb-3 pt-6 ${className}`} />;
}

export function CardContent({
  className = "",
  ...props
}: React.HTMLAttributes<HTMLDivElement> & { className?: string }) {
  return <div {...props} className={`px-6 pb-6 ${className}`} />;
}
