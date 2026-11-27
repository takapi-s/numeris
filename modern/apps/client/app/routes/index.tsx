import { db } from "@packages/db/client.server";
import { roomPlayers, rooms } from "@packages/db/schemas";
import { desc, inArray } from "drizzle-orm";
import { Form, Link, href, redirect } from "react-router";
import { DeckService } from "../domain/DeckService";
import { PlayerService } from "../domain/PlayerService";
import { RoomService } from "../domain/RoomService";
import { DeckRepository } from "../domain/repositories/DeckRepository";
import { PlayerRepository } from "../domain/repositories/PlayerRepository";
import { RoomRepository } from "../domain/repositories/RoomRepository";
import { PageShell } from "../components/ui/PageShell";
import type { Route } from "./+types/index";

type RoomSummary = {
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
  const me = await playerService.ensurePlayerFromSession(args.request);
  const activeDeck = me
    ? await new DeckService(new DeckRepository(dbClient)).ensureStarterDeck(me.playerId)
    : null;

  const roomRows = await dbClient
    .select({
      id: rooms.id,
      publicId: rooms.publicId,
      code: rooms.code,
      status: rooms.status,
      createdAt: rooms.createdAt,
    })
    .from(rooms)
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

  const summaries: RoomSummary[] = roomRows.map((r) => ({
    publicId: String(r.publicId),
    code: String(r.code ?? r.publicId),
    status: r.status,
    players: playersByRoomId.get(r.id) ?? 0,
  }));

  return { rooms: summaries, me, activeDeck };
}

export async function action(args: Route.ActionArgs) {
  const dbClient = db({ DATABASE_URL: args.context.cloudflare.env.HYPERDRIVE.connectionString });
  const playerService = new PlayerService(
    new PlayerRepository(dbClient),
    args.context.cloudflare.env,
  );
  const me = await playerService.requirePlayer(args.request);
  const activeDeck = await new DeckService(new DeckRepository(dbClient)).requireActiveDeck(
    me.playerId,
  );
  const roomService = new RoomService(new RoomRepository(dbClient));

  const formData = await args.request.formData();
  const intent = String(formData.get("intent") ?? "");

  if (intent === "create_room") {
    const createdRoom = await roomService.createRoom(me.playerId, activeDeck.id);
    throw redirect(href("/rooms/:roomID", { roomID: String(createdRoom.code) }));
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
      return { label: "対戦中", tone: "bg-table-pill text-table-accent ring-1 border-table-border" };
    case "finished":
      return { label: "終了", tone: "bg-table-pill text-table-ink ring-1 border-table-border" };
  }
}

export default function IndexRoute({ loaderData }: Route.ComponentProps) {
  const { rooms: roomList, me, activeDeck } = loaderData;

  return (
    <PageShell>
        <header className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="grid h-10 w-10 place-items-center rounded-btn bg-table-pill border border-table-border backdrop-blur">
              <span className="text-sm font-semibold tracking-wide">N</span>
            </div>
            <div>
              <p className="text-xs font-medium text-table-ink-muted">Numeris</p>
              <h1 className="text-lg font-semibold tracking-tight sm:text-xl">
                ルームを選んで対戦
              </h1>
            </div>
          </div>

          <nav className="flex items-center gap-2">
            <Link
              to={href("/decks")}
              className="inline-flex items-center justify-center rounded-btn bg-table-pill px-3 py-2 text-sm font-medium text-table-ink border border-table-border backdrop-blur transition hover:bg-table-surface"
            >
              デッキ
            </Link>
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
                    className="inline-flex w-full items-center justify-center rounded-btn bg-table-accent px-4 py-2.5 text-sm font-semibold text-table-accent-ink shadow-[0_0_0_1px_rgba(255,255,255,0.15)_inset] transition hover:brightness-110 active:brightness-95"
                  >
                    新規ルームを作成
                  </button>
                </Form>
                <p className="mt-2 text-xs text-table-ink-muted">
                  参加可能なルームがなければ、作成して招待してください。
                </p>
                {activeDeck ? (
                  <p className="mt-2 text-xs text-table-ink-muted">現在の使用デッキ: {activeDeck.name}</p>
                ) : null}
              </div>
            )}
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
                  <p className="text-sm font-medium text-table-ink">ルームがまだありません</p>
                  <p className="mt-1 text-sm text-table-ink-muted">
                    まずは新規ルームを作成して、対戦を始めましょう。
                  </p>
                </div>
              </div>
            ) : (
              <ul className="grid gap-3 px-5 pb-6 sm:grid-cols-2">
                {roomList.map((room) => {
                  const isRoomFull = room.players >= 4;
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
                          <p className="mt-1 text-xs text-table-ink-muted">プレイヤー {room.players}/4</p>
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
                            window.location.href = href("/rooms/:roomID", { roomID: room.code });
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
