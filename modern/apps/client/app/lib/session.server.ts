import { createCookieSessionStorage } from "react-router";

type SessionData = {
  playerId?: string;
  displayName?: string;
};

/**
 * Worker の実行時バインディング。
 * SESSION_SECRET は wrangler secret（本番）/ .dev.vars（ローカル）で注入する。
 * モジュールスコープでは env を参照できないため、リクエストごとに受け取る。
 */
export type SessionEnv = {
  SESSION_SECRET?: string;
};

const MIN_SECRET_LENGTH = 32;

function readSecret(env: SessionEnv | undefined): string {
  const secret = env?.SESSION_SECRET?.trim();
  if (!secret) {
    throw new Error(
      "SESSION_SECRET is not configured. Set it with `wrangler secret put SESSION_SECRET` in production, or add SESSION_SECRET to .dev.vars for local development.",
    );
  }
  if (secret.length < MIN_SECRET_LENGTH) {
    throw new Error(
      `SESSION_SECRET must be at least ${MIN_SECRET_LENGTH} characters long (received ${secret.length}).`,
    );
  }
  return secret;
}

/**
 * 本番ビルド（react-router build / wrangler deploy）では必ず secure。
 * `react-router dev` は http://localhost なので secure を外す。
 * どちらもビルド時に確定するため、実行時の env には依存しない。
 */
const isProductionBuild = import.meta.env.PROD;

function createStorage(env: SessionEnv | undefined) {
  return createCookieSessionStorage<SessionData>({
    cookie: {
      name: "__numeris",
      httpOnly: true,
      path: "/",
      // OAuth などのトップレベル遷移で cookie を送るため lax を維持する。
      sameSite: "lax",
      secrets: [readSecret(env)],
      secure: isProductionBuild,
    },
  });
}

export async function getSession(request: Request, env: SessionEnv | undefined) {
  return createStorage(env).getSession(request.headers.get("Cookie"));
}

export function commitSession(
  session: Awaited<ReturnType<typeof getSession>>,
  env: SessionEnv | undefined,
) {
  return createStorage(env).commitSession(session);
}

export function destroySession(
  session: Awaited<ReturnType<typeof getSession>>,
  env: SessionEnv | undefined,
) {
  return createStorage(env).destroySession(session);
}

/**
 * 「セッションの参照先が消えた」ときに返す破棄用の Set-Cookie 値。
 *
 * destroySession だけだと `Expires=Thu, 01 Jan 1970` になる。Max-Age=0 も
 * 明示しておき、古いブラウザでも確実に消す。Cookie を消す処理を
 * ルートごとに書くと片方だけ残るので、必ずこの関数を通す。
 */
export async function expiredSessionCookie(
  session: Awaited<ReturnType<typeof getSession>>,
  env: SessionEnv | undefined,
) {
  const expired = await destroySession(session, env);
  return `${expired}; Max-Age=0`;
}
