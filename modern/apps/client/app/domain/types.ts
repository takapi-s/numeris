import type { db as dbFactory } from "@packages/db/client.server";

export type DrizzleDB = ReturnType<typeof dbFactory>;

/** トランザクション内のクライアント（`db.transaction(cb)` の cb 引数）。 */
export type DrizzleTx = Parameters<Parameters<DrizzleDB["transaction"]>[0]>[0];
