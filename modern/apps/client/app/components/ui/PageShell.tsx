import type React from "react";

/**
 * 画面の土台。色は table-bg 一色（Figma に装飾グラデーションは無い）。
 * ゲーム卓は 1440x900 前提のレイアウトを自前で組むため wide を使う。
 */
export function PageShell({
  children,
  wide = false,
}: {
  children: React.ReactNode;
  wide?: boolean;
}) {
  return (
    <div className="min-h-dvh bg-table-bg text-table-ink">
      <div
        className={
          wide
            ? "mx-auto w-full max-w-[1440px] px-12 py-6"
            : "mx-auto w-full max-w-4xl px-6 pb-12 pt-8"
        }
      >
        {children}
      </div>
    </div>
  );
}
