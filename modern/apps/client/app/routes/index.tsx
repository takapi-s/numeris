import { db } from "@packages/db/client.server";
import { roomPlayers, rooms, uiEvents } from "@packages/db/schemas";
import { desc, inArray, ne } from "drizzle-orm";
import { useCallback, useEffect, useRef, useState } from "react";
import { Form, Link, data, href, redirect, useNavigate, useRevalidator } from "react-router";
import { Button } from "../components/ui/Button";
import { Input } from "../components/ui/Input";
import { BgmToggle } from "../components/audio/BgmToggle";
import { PageShell } from "../components/ui/PageShell";
import { DeckService } from "../domain/DeckService";
import { PlayerService } from "../domain/PlayerService";
import { RoomService } from "../domain/RoomService";
import { DeckRepository } from "../domain/repositories/DeckRepository";
import { PlayerRepository } from "../domain/repositories/PlayerRepository";
import { MAX_ROOM_PLAYERS, RoomRepository } from "../domain/repositories/RoomRepository";
import { ROOM_CODE_LENGTH, isRoomCode, normalizeRoomCode } from "../domain/roomCode";
import { uiLogger } from "../lib/uiLog";
import { joinByCodePayload } from "../lib/uiEventPayloads";
import { supabaseBrowser } from "../lib/supabase.client";
import type { Route } from "./+types/index";

type RoomSummary = {
  id: number;
  publicId: string;
  code: string;
  status: "waiting" | "in_game" | "finished";
  players: number;
};

export const meta: Route.MetaFunction = () => [{ title: "Numeris" }];

export async function loader(args: Route.LoaderArgs) {
  const dbClient = db({ DATABASE_URL: args.context.cloudflare.env.HYPERDRIVE.connectionString });
  const playerService = new PlayerService(
    new PlayerRepository(dbClient),
    args.context.cloudflare.env,
  );
  const me = await playerService.resolvePlayer(args.request);
  // デッキは固定だが、プレイヤー作成時の配布（ensureStarterDeck）は残す。
  if (me) {
    await new DeckService(new DeckRepository(dbClient)).ensureStarterDeck(me.playerId);
  }

  // ロビーを開いたときに残骸（0人の部屋・24時間より古い部屋）を掃除する。
  // 1 ステートメントの DELETE なので読み取りのたびに走らせても軽い。
  // 掃除に失敗しても一覧は返す（掃除の失敗でロビーを 500 にしない）。
  try {
    await new RoomRepository(dbClient).purgeStaleRooms();
  } catch (error) {
    console.error("Failed to purge stale rooms", error);
  }

  const roomRows = await dbClient
    .select({
      id: rooms.id,
      publicId: rooms.publicId,
      code: rooms.code,
      status: rooms.status,
      createdAt: rooms.createdAt,
    })
    .from(rooms)
    // 終了した部屋は一覧に出さない（DB には残る。0人・24時間超は下の掃除で消える）。
    .where(ne(rooms.status, "finished"))
    .orderBy(desc(rooms.createdAt))
    .limit(50);

  const roomIds = roomRows.map((r) => r.id);
  const playersByRoomId = new Map<number, number>();
  if (roomIds.length) {
    const rpRows = await dbClient
      .select({ roomId: roomPlayers.roomId })
      .from(roomPlayers)
      .where(inArray(roomPlayers.roomId, roomIds));
    for (const row of rpRows) {
      playersByRoomId.set(row.roomId, (playersByRoomId.get(row.roomId) ?? 0) + 1);
    }
  }

  const summaries: RoomSummary[] = roomRows
    .map((r) => ({
      id: r.id,
      publicId: String(r.publicId),
      code: String(r.code ?? r.publicId),
      status: r.status,
      players: playersByRoomId.get(r.id) ?? 0,
    }))
    // 0 人の部屋は掃除で消えるが、掃除とこの読み取りの間に 0 人になった場合も出さない。
    .filter((room) => room.players > 0);

  return { rooms: summaries, me };
}

export async function action(args: Route.ActionArgs) {
  const dbClient = db({ DATABASE_URL: args.context.cloudflare.env.HYPERDRIVE.connectionString });
  const playerService = new PlayerService(
    new PlayerRepository(dbClient),
    args.context.cloudflare.env,
  );
  const me = await playerService.requirePlayer(args.request);
  const roomRepository = new RoomRepository(dbClient);
  const roomService = new RoomService(roomRepository);

  const formData = await args.request.formData();
  const intent = String(formData.get("intent") ?? "");

  if (intent === "create_room") {
    const activeDeck = await new DeckService(new DeckRepository(dbClient)).requireActiveDeck(
      me.playerId,
    );
    const createdRoom = await roomService.createRoom(me.playerId, activeDeck.id);
    throw redirect(href("/rooms/:roomID", { roomID: String(createdRoom.code) }));
  }

  if (intent === "join_by_code") {
    // 入力は trim → 大文字化 → 空白除去してから形式を見る（貼り付け・自動補完対策）。
    const code = normalizeRoomCode(String(formData.get("code") ?? ""));
    // 参加は成功（redirect）・失敗（400）で結果が分かれるので、**サーバー側**で
    // 成否と理由を ui_events に残す（クライアントは遷移してしまい、成功を観測できない）。
    // ログの失敗で参加そのものを落とさない（操作 > ログ）。
    const isE2E = args.request.headers.get("x-e2e") === "1";
    const actionId = globalThis.crypto?.randomUUID?.() ?? `srv-${Date.now()}`;
    const logJoin = async (ok: boolean, reason: string | null, roomId: number | null) => {
      try {
        await dbClient.insert(uiEvents).values({
          roomId,
          gameId: null,
          playerId: me.playerId,
          sessionId: isE2E ? "e2e" : null,
          screen: "lobby",
          controlId: "join-by-code",
          actionId,
          payload: { ...joinByCodePayload(ok, reason), e2e: isE2E ? true : undefined },
        });
      } catch (error) {
        console.error("Failed to record ui_event (join-by-code)", error);
      }
    };

    if (!isRoomCode(code)) {
      const reason = "ルームコードは6文字で入力してください";
      await logJoin(false, reason, null);
      return data({ joinError: reason }, { status: 400 });
    }

    const room = await roomRepository.getRoomByIdentifier(code);
    if (!room) {
      const reason = "そのコードのルームは見つかりません";
      await logJoin(false, reason, null);
      return data({ joinError: reason }, { status: 400 });
    }

    const playerCount = await roomRepository.countRoomPlayers(room.id);
    if (playerCount >= MAX_ROOM_PLAYERS) {
      const reason = "このルームは満員です";
      await logJoin(false, reason, room.id);
      return data({ joinError: reason }, { status: 400 });
    }

    try {
      await roomService.joinRoomByPublicId(code, me.playerId);
    } catch (error) {
      // 参加時のドメイン 400（満員など）は画面を壊さず、インラインで理由を出す。
      if (error instanceof Response && error.status === 400) {
        // Response の本文は 1 回しか読めない。ログと画面で同じ文言を使う。
        const reason = await error.text();
        await logJoin(false, reason, room.id);
        return data({ joinError: reason }, { status: 400 });
      }
      throw error;
    }

    await logJoin(true, null, room.id);
    throw redirect(href("/rooms/:roomID", { roomID: String(room.code ?? code) }));
  }

  throw new Response("Bad Request", { status: 400 });
}

function formatRoomStatus(status: RoomSummary["status"]) {
  switch (status) {
    case "waiting":
      return {
        label: "募集中",
        tone: "bg-table-pill text-table-accent ring-1 border-table-border",
      };
    case "in_game":
      return {
        label: "対戦中",
        tone: "bg-table-pill text-table-accent ring-1 border-table-border",
      };
    case "finished":
      return { label: "終了", tone: "bg-table-pill text-table-ink ring-1 border-table-border" };
  }
}

export default function IndexRoute({ loaderData, actionData }: Route.ComponentProps) {
  const { rooms: roomList, me } = loaderData;
  const revalidator = useRevalidator();
  const navigate = useNavigate();

  /** ロビーの操作ログ（試合にも部屋にも紐づかないものは room_id も null）。 */
  const logLobbyUi = (
    controlId: string,
    options: { roomId?: number | null; payload?: Record<string, unknown> } = {},
  ) => {
    uiLogger().log({
      screen: "lobby",
      controlId,
      actionId: uiLogger().newActionId(),
      roomId: options.roomId ?? null,
      gameId: null,
      payload: options.payload ?? {},
    });
  };

  // ルームコード入力（小文字・空白は表示時点で落とし、常に大文字6文字に揃える）。
  const [joinCode, setJoinCode] = useState("");
  const joinError =
    actionData && typeof actionData === "object" && "joinError" in actionData
      ? String((actionData as { joinError: unknown }).joinError)
      : null;

  // Realtime の連続イベントを 150ms に丸める。revalidate 中の取りこぼしは pending で拾う。
  const debounceRef = useRef<number | null>(null);
  const pendingRef = useRef(false);
  const refresh = useCallback(() => {
    if (debounceRef.current !== null) window.clearTimeout(debounceRef.current);
    debounceRef.current = window.setTimeout(() => {
      debounceRef.current = null;
      pendingRef.current = true;
      if (revalidator.state === "idle") {
        pendingRef.current = false;
        revalidator.revalidate();
      }
    }, 150);
  }, [revalidator]);

  useEffect(() => {
    if (revalidator.state === "idle" && pendingRef.current) {
      pendingRef.current = false;
      revalidator.revalidate();
    }
  }, [revalidator.state, revalidator]);

  // 一覧は loader の値をそのまま使い、Realtime は「再取得のきっかけ」だけに使う。
  // チャンネルが張れない環境では 3 秒ポーリングに切り替える（/rooms/:code と同じ方針）。
  useEffect(() => {
    let channel: ReturnType<ReturnType<typeof supabaseBrowser>["channel"]> | null = null;
    let pollTimer: number | null = null;
    let stopped = false;

    const startPolling = () => {
      if (stopped || pollTimer !== null) return;
      pollTimer = window.setInterval(refresh, 3000);
    };
    const stopPolling = () => {
      if (pollTimer === null) return;
      window.clearInterval(pollTimer);
      pollTimer = null;
    };

    try {
      const supabase = supabaseBrowser();
      channel = supabase
        .channel("lobby:rooms")
        .on("postgres_changes", { event: "*", schema: "public", table: "rooms" }, () => refresh())
        .on("postgres_changes", { event: "*", schema: "public", table: "room_players" }, () =>
          refresh(),
        )
        .subscribe((status) => {
          if (status === "SUBSCRIBED") {
            stopPolling();
            return;
          }
          if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
            startPolling();
          }
        });
    } catch {
      // env 未設定など（ローカルで Supabase が無い場合）はポーリングで代替する。
      startPolling();
    }

    return () => {
      stopped = true;
      stopPolling();
      channel?.unsubscribe();
    };
  }, [refresh]);

  // デバウンス中のタイマーもアンマウントで確実に落とす。
  useEffect(() => {
    return () => {
      if (debounceRef.current !== null) {
        window.clearTimeout(debounceRef.current);
        debounceRef.current = null;
      }
    };
  }, []);

  return (
    <PageShell>
      <header className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="grid h-10 w-10 place-items-center rounded-btn bg-table-pill border border-table-border backdrop-blur">
            <span className="text-sm font-semibold tracking-wide">N</span>
          </div>
          <div>
            <p className="text-xs font-medium text-table-ink-muted">Numeris</p>
            <h1 className="text-lg font-semibold tracking-tight sm:text-xl">ルームを選んで対戦</h1>
          </div>
        </div>

        <nav className="flex items-center gap-2">
          <BgmToggle screen="lobby" />
          <Link
            to={href("/player/setup")}
            className="inline-flex items-center justify-center rounded-btn bg-table-pill px-3 py-2 text-sm font-medium text-table-ink border border-table-border backdrop-blur transition hover:bg-table-surface"
          >
            プレイヤー
          </Link>
        </nav>
      </header>

      <section className="mt-6 grid gap-4 lg:grid-cols-3">
        <div className="rounded-panel bg-table-pill p-5 border border-table-border backdrop-blur">
          <p className="text-sm font-medium text-table-ink">クイックスタート</p>
          <p className="mt-1 text-sm text-table-ink-muted">
            ルーム作成または参加で、すぐにゲームを開始できます。
          </p>

          {!me ? (
            <div className="mt-4 rounded-btn bg-table-pill p-4 ring-1 border-table-border">
              <p className="text-sm font-medium text-table-ink">プレイヤー名が未設定です</p>
              <p className="mt-1 text-sm text-table-ink-muted">
                先にプレイヤー名を設定すると、ルーム作成・参加ができます。
              </p>
              <div className="mt-3">
                <Link
                  to={href("/player/setup")}
                  className="inline-flex w-full items-center justify-center rounded-btn bg-table-accent px-4 py-2 text-sm font-semibold text-table-accent-ink transition hover:bg-table-accent"
                >
                  プレイヤー名を設定
                </Link>
              </div>
            </div>
          ) : (
            <div className="mt-4">
              <Form method="post" action="?index" className="contents">
                <input type="hidden" name="intent" value="create_room" />
                <button
                  type="submit"
                  onClick={() => logLobbyUi("create-room")}
                  className="inline-flex w-full items-center justify-center rounded-btn bg-table-accent px-4 py-2.5 text-sm font-semibold text-table-accent-ink shadow-[0_0_0_1px_rgba(255,255,255,0.15)_inset] transition hover:brightness-110 active:brightness-95"
                >
                  新規ルームを作成
                </button>
              </Form>
              <p className="mt-2 text-xs text-table-ink-muted">
                参加可能なルームがなければ、作成して招待してください。
              </p>
            </div>
          )}

          <div className="mt-5 border-t border-table-border pt-4">
            <Form method="post" action="?index" className="space-y-2">
              <input type="hidden" name="intent" value="join_by_code" />
              <label htmlFor="room-code" className="block text-xs font-medium text-table-ink-muted">
                ルームコードで参加（6文字）
              </label>
              <div className="flex items-stretch gap-2">
                <Input
                  id="room-code"
                  name="code"
                  value={joinCode}
                  onChange={(event) =>
                    setJoinCode(
                      event.target.value
                        .toUpperCase()
                        .replace(/\s+/g, "")
                        .slice(0, ROOM_CODE_LENGTH),
                    )
                  }
                  placeholder="例: ABC234"
                  autoComplete="off"
                  autoCapitalize="characters"
                  spellCheck={false}
                  className="font-mono uppercase tracking-[0.3em] placeholder:tracking-normal"
                  aria-invalid={joinError ? true : undefined}
                  aria-describedby={joinError ? "room-code-error" : undefined}
                />
                <Button variant="secondary" type="submit" className="shrink-0 px-4">
                  参加
                </Button>
              </div>
              {joinError ? (
                <p
                  id="room-code-error"
                  role="alert"
                  className="text-xs font-medium text-table-accent"
                >
                  {joinError}
                </p>
              ) : null}
            </Form>
          </div>
        </div>

        <div className="lg:col-span-2 rounded-panel bg-table-pill border border-table-border backdrop-blur">
          <div className="flex items-start justify-between gap-3 px-5 pb-3 pt-5">
            <div>
              <h2 className="text-sm font-semibold text-table-ink">ルーム一覧</h2>
              <p className="mt-1 text-sm text-table-ink-muted">最大50件（新しい順）</p>
            </div>
            <div className="rounded-btn bg-table-surface px-3 py-2 text-xs text-table-ink-muted border border-table-border">
              合計 <span className="font-semibold text-table-ink">{roomList.length}</span> 件
            </div>
          </div>

          {roomList.length === 0 ? (
            <div className="px-5 pb-6">
              <div className="rounded-btn border border-dashed border-table-border bg-table-sunken p-6 text-center">
                <span className="inline-flex items-center rounded-badge bg-table-pill px-2.5 py-1 text-[10px] font-bold tracking-[0.08em] text-table-accent">
                  EMPTY
                </span>
                <p className="mt-3 text-sm font-medium text-table-ink">ルームがまだありません</p>
                <p className="mt-1 text-sm text-table-ink-muted">
                  まずは新規ルームを作成して、対戦を始めましょう。
                </p>
              </div>
            </div>
          ) : (
            <ul className="grid gap-3 px-5 pb-6 sm:grid-cols-2">
              {roomList.map((room) => {
                const isRoomFull = room.players >= 5;
                const canJoin = !isRoomFull && room.status === "waiting" && Boolean(me);
                const status = formatRoomStatus(room.status);

                return (
                  <li
                    key={room.code}
                    className="group relative overflow-hidden rounded-panel bg-table-surface p-4 border border-table-border transition hover:bg-table-sunken"
                  >
                    <div className="relative flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span
                            className={`inline-flex items-center rounded-badge px-2.5 py-1 text-xs font-semibold ${status.tone}`}
                          >
                            {status.label}
                          </span>
                          {isRoomFull ? (
                            <span className="inline-flex items-center rounded-badge bg-table-pill px-2.5 py-1 text-xs font-semibold text-table-ink ring-1 border-table-border">
                              満室
                            </span>
                          ) : null}
                        </div>
                        <p className="mt-2 truncate text-sm font-semibold text-table-ink">
                          Room #{room.code}
                        </p>
                        <p className="mt-1 text-xs text-table-ink-muted">
                          プレイヤー {room.players}/5
                        </p>
                      </div>

                      <button
                        type="button"
                        className={[
                          "shrink-0 rounded-btn px-3 py-2 text-sm font-semibold transition",
                          canJoin
                            ? "bg-white text-table-accent-ink hover:bg-table-accent"
                            : "cursor-not-allowed bg-table-pill text-table-ink-muted border border-table-border",
                        ].join(" ")}
                        onClick={() => {
                          if (!canJoin) return;
                          // 一覧から部屋を開く操作。SPA 遷移にして、バッファ中のログを落とさない。
                          logLobbyUi("open-room", {
                            roomId: room.id,
                            payload: { code: room.code },
                          });
                          navigate(href("/rooms/:roomID", { roomID: room.code }));
                        }}
                        disabled={!canJoin}
                      >
                        参加
                      </button>
                    </div>

                    {!me ? (
                      <p className="relative mt-3 text-xs text-table-ink-muted">
                        参加するには「プレイヤー名を設定」が必要です。
                      </p>
                    ) : room.status !== "waiting" ? (
                      <p className="relative mt-3 text-xs text-table-ink-muted">
                        このルームは現在参加できません。
                      </p>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </section>
    </PageShell>
  );
}
