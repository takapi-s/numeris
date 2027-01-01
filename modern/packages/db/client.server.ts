import { AsyncLocalStorage } from "node:async_hooks";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";

/**
 * リクエスト単位の DB 計測。
 * Server-Timing の `db;dur` に出す。`queries` は発行した SQL ステートメント数。
 *
 * 注意: postgres-js の呼び出し回数を数えると `BEGIN`/`COMMIT` を 1 回と数えてしまい、
 * トランザクション内のステートメントが数に入らない。件数は Drizzle のクエリロガー
 * （ステートメントごとに 1 回呼ばれる）で数える。時間は postgres-js 呼び出しを包んで
 * 測る（トランザクションは begin〜commit の合計になる）。
 */
export type DbTiming = { ms: number; queries: number };

const storage = new AsyncLocalStorage<DbTiming>();

/** そのリクエストの DB 累計（未計測時は 0）。 */
export function currentDbTiming(): DbTiming {
  return storage.getStore() ?? { ms: 0, queries: 0 };
}

/** リクエスト処理を計測スコープで包む。 */
export function withDbTiming<T>(timing: DbTiming, fn: () => T): T {
  return storage.run(timing, fn);
}

function record(ms: number) {
  const timing = storage.getStore();
  if (!timing) return;
  timing.ms += ms;
}

function countStatement() {
  const timing = storage.getStore();
  if (!timing) return;
  timing.queries += 1;
}

/** ステートメント単位のカウンタ（Drizzle のロガーフック）。 */
const statementCounter = {
  logQuery() {
    countStatement();
  },
};

function timed<T>(fn: () => T): T {
  const start = performance.now();
  const result = fn() as { then?: unknown } | undefined;
  const done = () => record(performance.now() - start);

  // postgres-js の PendingQuery は thenable だが .values() などの独自メソッドを持つ。
  // .finally() で包むとそれらが失われて drizzle が壊れるので、then だけを差し替える。
  if (result && typeof result.then === "function") {
    const thenable = result as { then: (...args: unknown[]) => unknown };
    const originalThen = thenable.then.bind(result);
    thenable.then = (onFulfilled?: unknown, onRejected?: unknown) =>
      originalThen(
        (value: unknown) => {
          done();
          return typeof onFulfilled === "function" ? onFulfilled(value) : value;
        },
        (error: unknown) => {
          done();
          if (typeof onRejected === "function") return onRejected(error);
          throw error;
        },
      );
    return result as T;
  }

  done();
  return result as T;
}

type AnyFn = (...args: never[]) => unknown;

/** postgres-js のインスタンスを、呼び出し時間を記録する Proxy で包む。 */
function instrument<T extends AnyFn>(target: T): T {
  return new Proxy(target, {
    apply(t, thisArg, args) {
      return timed(() => Reflect.apply(t as AnyFn, thisArg, args as never[]));
    },
    get(t, prop, receiver) {
      const value = Reflect.get(t, prop, receiver);
      if (typeof value === "function") {
        return function instrumentedMethod(this: unknown, ...args: never[]) {
          return timed(() => Reflect.apply(value as AnyFn, t, args));
        };
      }
      return value;
    },
  }) as T;
}

export const db = (env: { DATABASE_URL: string }) => {
  const client = postgres(env.DATABASE_URL, { prepare: false });
  const timedClient = instrument(client as unknown as AnyFn);
  return drizzle(timedClient as never, { logger: statementCounter });
};
