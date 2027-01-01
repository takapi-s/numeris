import { createRequestHandler } from "react-router";
import { type DbTiming, withDbTiming } from "@packages/db/client.server";

declare module "react-router" {
  export interface AppLoadContext {
    cloudflare: {
      env: Env;
      ctx: ExecutionContext;
    };
  }
}

const requestHandler = createRequestHandler(
  () => import("virtual:react-router/server-build"),
  import.meta.env.MODE,
);

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    // Chrome DevToolsのリクエストをフィルタリング
    if (url.pathname.startsWith("/.well-known/")) {
      return new Response("Not Found", { status: 404 });
    }

    const startedAt = performance.now();
    const timing: DbTiming = { ms: 0, queries: 0 };

    const response = await withDbTiming(timing, () =>
      requestHandler(request, { cloudflare: { env, ctx } }),
    );

    // Server-Timing: app = ハンドラ処理（DB 待ちを除く）、db = DB 累計。
    // 計測コントラクトなので書式（app;dur= / db;dur=）は変えない。
    const wall = performance.now() - startedAt;
    const dbMs = timing.ms;
    const app = Math.max(0, wall - dbMs);
    const headers = new Headers(response.headers);
    headers.set("Server-Timing", `app;dur=${app.toFixed(1)}, db;dur=${dbMs.toFixed(1)}`);
    headers.set("X-Db-Queries", String(timing.queries));
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  },
} satisfies ExportedHandler<Env>;
