import { db } from "@packages/db/client.server";
import { gameEvents } from "@packages/db/schemas";
import { desc, eq } from "drizzle-orm";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Form, Link, data, href } from "react-router";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { Card, CardContent, CardHeader } from "../../components/ui/Card";
import { PageShell } from "../../components/ui/PageShell";
import { GameService } from "../../domain/GameService";
import { PlayerService } from "../../domain/PlayerService";
import { PlayerRepository } from "../../domain/repositories/PlayerRepository";
import type { GameState } from "../../game/domain/GameState";
import { describeGameResult } from "../../game/domain/gameResult";
import { describeGameTable } from "../../game/domain/gameTableView";
import { supabaseBrowser } from "../../lib/supabase.client";
import type { Route } from "./+types/route";

export const meta: Route.MetaFunction = () => [{ title: "Game" }];

/** フォーム未送信の項目を undefined として扱う（空文字を対象IDにしない）。 */
function optionalFormValue(value: FormDataEntryValue | null): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

type LoaderData = {
  room: { id: number; publicId: string; code: string };
  game: { id: number; state: any } | null;
  events: Array<{ type: string; createdAt: string }>;
  me: { playerId: string; displayName: string };
};

export async function loader(args: Route.LoaderArgs): Promise<LoaderData> {
  const roomPublicId = args.params.roomID;
  if (!roomPublicId) throw new Response("roomID is required", { status: 400 });

  const dbClient = db({ DATABASE_URL: args.context.cloudflare.env.HYPERDRIVE.connectionString });
  const me = await new PlayerService(
    new PlayerRepository(dbClient as any),
    args.context.cloudflare.env,
  ).requirePlayer(args.request);

  const gameService = new GameService(dbClient);
  const { room, game } = await gameService.getGameByRoomPublicId(roomPublicId);

  const eventRows = await dbClient
    .select({ type: gameEvents.type, createdAt: gameEvents.createdAt })
    .from(gameEvents)
    .where(eq(gameEvents.roomId, room.id))
    .orderBy(desc(gameEvents.createdAt))
    .limit(20);

  return {
    room: {
      id: room.id,
      publicId: String(room.publicId),
      code: String(room.code ?? room.publicId),
    },
    game: game ? { id: game.id, state: game.state as any } : null,
    events: eventRows.map((e) => ({ type: e.type, createdAt: e.createdAt.toISOString() })),
    me,
  };
}

export async function action(args: Route.ActionArgs) {
  const roomPublicId = args.params.roomID;
  if (!roomPublicId) throw new Response("roomID is required", { status: 400 });

  const dbClient = db({ DATABASE_URL: args.context.cloudflare.env.HYPERDRIVE.connectionString });
  const me = await new PlayerService(
    new PlayerRepository(dbClient as any),
    args.context.cloudflare.env,
  ).requirePlayer(args.request);
  const form = await args.request.formData();
  const intent = String(form.get("intent") ?? "");

  const gameService = new GameService(dbClient);
  try {
    if (intent === "draw") {
      await gameService.applyIntent(roomPublicId, me.playerId, { type: "draw" });
      return null;
    }
    if (intent === "pass") {
      await gameService.applyIntent(roomPublicId, me.playerId, { type: "pass" });
      return null;
    }
    if (intent === "play") {
      const cardId = String(form.get("cardId") ?? "");
      if (!cardId) throw new Response("cardId required", { status: 400 });
      await gameService.applyIntent(roomPublicId, me.playerId, {
        type: "play",
        cardId,
        targetCardId: optionalFormValue(form.get("targetCardId")),
        targetPlayerId: optionalFormValue(form.get("targetPlayerId")),
      });
      return null;
    }
    if (intent === "start") {
      await gameService.startGame(roomPublicId);
      return null;
    }

    throw new Response("Unknown intent", { status: 400 });
  } catch (error) {
    // ルール違反は 400 で返ってくる。HTTP も 400 にしつつ、actionData で画面に理由を出す。
    if (error instanceof Response && error.status === 400) {
      return data({ error: await error.text() }, { status: 400 });
    }
    throw error;
  }
}

export default function GameRoute({ loaderData, actionData }: Route.ComponentProps) {
  const { room, game, events, me } = loaderData;
  const [realtimeEvents, setRealtimeEvents] = useState(events);
  const state = game?.state as any;
  const actionError =
    actionData && typeof actionData === "object" && "error" in actionData
      ? String((actionData as { error: unknown }).error)
      : null;
  const table = useMemo(
    () => describeGameTable(state as GameState | null | undefined, me.playerId),
    [state, me.playerId],
  );
  const myHand = useMemo(() => {
    const hands = state?.hands ?? {};
    return (hands[me.playerId] ?? []) as Array<any>;
  }, [state, me.playerId]);

  const result = useMemo(
    () => describeGameResult(state as GameState | null | undefined, me.playerId),
    [state, me.playerId],
  );

  const refreshEvents = useCallback(async () => {
    try {
      const supabase = supabaseBrowser();
      const { data, error } = await supabase
        .from("game_events")
        .select("type, created_at")
        .eq("room_id", room.id)
        .order("created_at", { ascending: false })
        .limit(20);
      if (error || !data) return;
      setRealtimeEvents(
        data.map((row: any) => ({
          type: row.type,
          createdAt: new Date(row.created_at).toISOString(),
        })),
      );
    } catch {
      // env未設定など
    }
  }, [room.id]);

  useEffect(() => {
    let channel: ReturnType<ReturnType<typeof supabaseBrowser>["channel"]> | null = null;
    try {
      const supabase = supabaseBrowser();
      channel = supabase
        .channel(`game:${room.id}`)
        .on(
          "postgres_changes",
          { event: "*", schema: "public", table: "game_events", filter: `room_id=eq.${room.id}` },
          () => void refreshEvents(),
        )
        .subscribe();
    } catch {
      // env未設定など
    }

    return () => {
      channel?.unsubscribe();
    };
  }, [room.id, refreshEvents]);

  return (
    <PageShell>
      <header className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs font-medium text-table-ink-muted">Game</p>
          <h1 className="truncate text-lg font-semibold tracking-tight sm:text-xl">
            Room #{room.code}
          </h1>
        </div>
        <div className="flex items-center gap-2">
          <Link to={href("/rooms/:roomID", { roomID: room.code })}>
            <Button variant="secondary" size="sm" type="button">
              Room
            </Button>
          </Link>
          <Link to={href("/")}>
            <Button variant="ghost" size="sm" type="button">
              Home
            </Button>
          </Link>
        </div>
      </header>

      {actionError ? (
        <div
          className="mt-4 rounded-btn border border-table-border bg-table-pill p-4"
          data-testid="game-error"
          role="alert"
        >
          <p className="text-sm font-semibold text-table-ink">{actionError}</p>
        </div>
      ) : null}

      <section className="mt-6 grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-table-ink">My Hand</h2>
              <p className="mt-1 text-sm text-table-ink-muted">
                {me.displayName} <span className="text-table-ink-muted">({me.playerId})</span>
              </p>
            </div>
            <Badge tone={result.tone}>{result.statusLabel}</Badge>
          </CardHeader>

          <CardContent>
            {result.headline ? (
              <div
                className="mb-4 rounded-btn border border-table-border bg-table-surface p-4"
                data-testid="game-result"
              >
                <p className="text-base font-semibold text-table-ink">{result.headline}</p>
                {result.detail ? (
                  <p className="mt-1 text-sm text-table-ink-muted">{result.detail}</p>
                ) : null}
                <p className="mt-2 text-xs text-table-ink-muted">ゲームは終了しました。操作は無効です。</p>
              </div>
            ) : null}
            {myHand.length === 0 ? (
              <div className="rounded-btn border border-dashed border-table-border bg-table-sunken p-6 text-center">
                <p className="text-sm font-medium text-table-ink">手札がありません</p>
                <p className="mt-1 text-sm text-table-ink-muted">
                  {result.isOver ? "ゲームは終了しています。" : "Draw でカードを引いてください。"}
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                {myHand.map((c) => (
                  <Form
                    key={c.id}
                    method="post"
                    className="rounded-panel bg-table-surface p-4 border border-table-border"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold text-table-ink">
                          {c.color} {c.number}
                        </p>
                        <p className="mt-1 truncate text-xs text-table-ink-muted">
                          {c.abilityName ?? "-"}
                        </p>
                      </div>
                      <Badge tone="neutral" className="shrink-0">
                        #{String(c.id).slice(0, 4)}
                      </Badge>
                    </div>
                    <input type="hidden" name="intent" value="play" />
                    <input type="hidden" name="cardId" value={c.id} />
                    <div className="mt-3">
                      <Button
                        variant="secondary"
                        size="sm"
                        className="w-full"
                        type="submit"
                        disabled={!result.canAct}
                      >
                        Play
                      </Button>
                    </div>
                  </Form>
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        <div className="space-y-4">
          <Card>
            <CardHeader>
              <h2 className="text-sm font-semibold text-table-ink">Table</h2>
              <p className="mt-1 text-sm text-table-ink-muted">場と手番</p>
            </CardHeader>
            <CardContent className="space-y-3" data-testid="game-table">
              <div>
                <p className="text-xs text-table-ink-muted">捨て札（これに色か数字を合わせる）</p>
                {table.discardTop ? (
                  <p className="mt-1 flex items-baseline gap-2">
                    <span className="text-lg font-semibold text-table-ink">
                      {table.discardTop.color} {table.discardTop.number}
                    </span>
                    <span className="text-xs text-table-ink-muted">
                      {table.discardTop.abilityName ?? "効果なし"}
                    </span>
                  </p>
                ) : (
                  <p className="mt-1 text-sm text-table-ink-muted">まだ場にカードがありません</p>
                )}
                <p className="mt-1 text-xs text-table-ink-muted">
                  捨て札 {table.discardCount} 枚 / 山札 {table.deckCount} 枚
                </p>
              </div>

              <div className="rounded-btn bg-table-surface p-3 border border-table-border">
                <p className="text-xs text-table-ink-muted">手番</p>
                <p className="mt-1 text-sm font-semibold text-table-ink">
                  {table.currentTurnDisplayName ?? "不明"}
                  {table.isViewerTurn ? (
                    <span className="ml-2 text-table-accent">あなたの番です</span>
                  ) : (
                    <span className="ml-2 text-table-ink-muted">待ち</span>
                  )}
                </p>
              </div>

              {table.opponents.length ? (
                <ul className="space-y-1">
                  {table.opponents.map((o) => (
                    <li key={o.playerId} className="flex items-center justify-between text-sm">
                      <span className="truncate text-table-ink">{o.displayName}</span>
                      <span className="text-table-ink-muted">手札 {o.handCount} 枚</span>
                    </li>
                  ))}
                </ul>
              ) : null}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <h2 className="text-sm font-semibold text-table-ink">Actions</h2>
              <p className="mt-1 text-sm text-table-ink-muted">ゲーム操作</p>
            </CardHeader>
            <CardContent className="space-y-2">
              {!game ? (
                <Form method="post" className="contents">
                  <input type="hidden" name="intent" value="start" />
                  <Button variant="primary" className="w-full" type="submit">
                    Start（未開始なら）
                  </Button>
                </Form>
              ) : null}
              <Form method="post" className="contents">
                <input type="hidden" name="intent" value="draw" />
                <Button
                  variant="secondary"
                  className="w-full"
                  type="submit"
                  disabled={!result.canAct}
                >
                  Draw
                </Button>
              </Form>
              <Form method="post" className="contents">
                <input type="hidden" name="intent" value="pass" />
                <Button variant="ghost" className="w-full" type="submit" disabled={!result.canAct}>
                  Pass
                </Button>
              </Form>
              {result.isOver ? (
                <p className="pt-1 text-xs text-table-ink-muted">
                  ゲームは終了しています。Room に戻って結果を確認してください。
                </p>
              ) : null}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-table-ink">Events</h2>
                <p className="mt-1 text-sm text-table-ink-muted">Realtime（直近20件）</p>
              </div>
              <Badge tone="neutral">{realtimeEvents.length}</Badge>
            </CardHeader>
            <CardContent>
              <ul className="space-y-2 text-sm">
                {realtimeEvents.map((e, idx) => (
                  <li
                    key={`${e.createdAt}-${idx}`}
                    className="rounded-btn bg-table-surface p-3 border border-table-border"
                  >
                    <p className="text-xs text-table-ink-muted">{e.createdAt}</p>
                    <p className="mt-1 font-semibold text-table-ink">{e.type}</p>
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>
        </div>
      </section>

      <section className="mt-4">
        <Card>
          <CardHeader>
            <h2 className="text-sm font-semibold text-table-ink">State（暫定）</h2>
            <p className="mt-1 text-sm text-table-ink-muted">デバッグ表示</p>
          </CardHeader>
          <CardContent>
            <pre className="overflow-x-auto rounded-btn bg-table-sunken p-4 text-xs text-table-ink border border-table-border">
              {JSON.stringify(game?.state ?? {}, null, 2)}
            </pre>
          </CardContent>
        </Card>
      </section>
    </PageShell>
  );
}
