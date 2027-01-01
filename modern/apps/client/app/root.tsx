import {
  Links,
  Meta,
  Outlet,
  Scripts,
  ScrollRestoration,
  isRouteErrorResponse,
} from "react-router";
import { AudioProvider } from "./audio/AudioProvider";
import { ToastContainer } from "./components/Toast";

import type { Route } from "./+types/root";
import "./app.css";

export const links: Route.LinksFunction = () => [
  { rel: "preconnect", href: "https://fonts.googleapis.com" },
  {
    rel: "preconnect",
    href: "https://fonts.gstatic.com",
    crossOrigin: "anonymous",
  },
  {
    rel: "stylesheet",
    href: "https://fonts.googleapis.com/css2?family=Inter:ital,opsz,wght@0,14..32,100..900;1,14..32,100..900&family=Noto+Sans+JP:wght@400;500;700&family=Shippori+Mincho:wght@600;700&display=swap",
  },
];

export function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ja">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <Meta />
        <Links />
      </head>
      <body>
        {children}
        <ScrollRestoration />
        <Scripts />
      </body>
    </html>
  );
}

export default function App({ loaderData }: Route.ComponentProps) {
  return (
    <AudioProvider>
      <Outlet />
      <ToastContainer />
    </AudioProvider>
  );
}

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  let status = "500";
  let title = "問題が発生しました";
  let detail = "時間をおいて、もう一度お試しください。";
  let stack: string | undefined;

  if (isRouteErrorResponse(error)) {
    status = String(error.status);
    if (error.status === 404) {
      title = "ページが見つかりません";
      detail = "URL が変わったか、ルームが削除された可能性があります。";
    } else {
      title = "リクエストを処理できませんでした";
      detail = error.statusText || error.data || detail;
    }
  } else if (error instanceof Error) {
    detail = import.meta.env.DEV ? error.message : detail;
    if (import.meta.env.DEV) stack = error.stack;
  }

  return (
    <main className="min-h-dvh bg-table-bg px-12 py-16 text-table-ink">
      <div className="mx-auto w-full max-w-[960px] rounded-panel border border-table-border bg-table-panel px-12 py-10">
        {/* 赤は使わない。エラーは pill 地 + accent 文字のバッジで表す（Figma にエラー色が無い） */}
        <span className="inline-flex items-center rounded-badge bg-table-pill px-3 py-1.5 text-[10px] font-bold tracking-[0.1em] text-table-accent">
          ERROR {status}
        </span>
        <h1 className="mt-4 text-[32px] font-bold leading-[1.5]">{title}</h1>
        <p className="mt-3 max-w-[620px] text-[14px] leading-relaxed text-table-ink-muted">
          {detail}
        </p>
        <div className="mt-8 flex items-center gap-3">
          <a
            href="/"
            className="inline-flex h-[56px] w-[238px] items-center justify-center rounded-cta bg-table-accent text-[15px] font-bold text-table-accent-ink hover:brightness-105"
          >
            ホームに戻る
          </a>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="inline-flex h-[56px] w-[180px] items-center justify-center rounded-cta border border-table-border text-[15px] font-bold text-table-ink hover:bg-table-pill"
          >
            再試行
          </button>
        </div>
        {stack ? (
          <pre className="mt-8 overflow-x-auto rounded-btn bg-table-sunken p-4 text-[11px] text-table-ink-muted">
            {stack}
          </pre>
        ) : null}
      </div>
    </main>
  );
}
