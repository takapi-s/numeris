/**
 * 手書きの Workers バインディング宣言。
 * worker-configuration.d.ts は `wrangler types` が毎回上書きするため、
 * ここで追加の secret を宣言する。
 */
declare namespace Cloudflare {
  interface Env {
    /** wrangler secret / .dev.vars で注入する cookie 署名鍵（32文字以上）。 */
    SESSION_SECRET?: string;
  }
}
