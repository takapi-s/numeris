import { db } from "@packages/db/client.server";
import { useCallback, useEffect } from "react";
import { Form, Link, href, redirect, useRevalidator } from "react-router";
import { InviteCard } from "../../components/game/InviteCard";

/** 5 席ぶんの固定スロット（key に index を使わない）。 */
const SEAT_SLOTS = ["seat-1", "seat-2", "seat-3", "seat-4", "seat-5"];
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { Card, CardContent, CardHeader } from "../../components/ui/Card";
import { PageShell } from "../../components/ui/PageShell";
import { DeckService } from "../../domain/DeckService";
import { GameService } from "../../domain/GameService";
import { PlayerService } from "../../domain/PlayerService";
import { RoomService } from "../../domain/RoomService";
import { DeckRepository } from "../../domain/repositories/DeckRepository";
import { PlayerRepository } from "../../domain/repositories/PlayerRepository";
import { RoomRepository } from "../../domain/repositories/RoomRepository";
import { supabaseBrowser } from "../../lib/supabase.client";
import type { Route } from "./+types/route";

export const meta: Route.MetaFunction = () => [{ title: "Room" }];

type LoaderData = {
  room: {
    id: number;
    publicId: string;
    code: string;
    status: "waiting" | "in_game" | "finished";
    selectedDeck: { id: string; name: string; baseTemplateName: string } | null;
  };
  players: Array<{ playerId: string; displayName: string; isOwner: boolean }>;
  me: { playerId: string; isOwner: boolean };
  availableDecks: Array<{ id: string; name: string; isActive: boolean; baseTemplateName: string }>;
};

export async function loader(args: Route.LoaderArgs): Promise<LoaderData> {
  const roomPublicId = args.params.roomID;
  if (!roomPublicId) throw new Response("roomID is required", { status: 400 });

  const dbClient = db({ DATABASE_URL: args.context.cloudflare.env.HYPERDRIVE.connectionString });

  const playerService = new PlayerService(
    new PlayerRepository(dbClient),
    args.context.cloudflare.env,
  );
  const me = await playerService.requirePlayer(args.request);
  const deckRepo = new DeckRepository(dbClient);
  const deckService = new DeckService(deckRepo);
  const roomRepo = new RoomRepository(dbClient);

  const room = await roomRepo.getRoomByIdentifier(roomPublicId);
  if (!room) throw new Response("Room not found", { status: 404 });

  const roomService = new RoomService(roomRepo);
  const joinedRoom = await roomService.joinRoomByPublicId(roomPublicId, me.playerId);

  // 参加していなければ参加（Supabase移行前提で、アクセス時に自動参加）
  const playerRows = await roomRepo.listRoomPlayers(joinedRoom.id);
  const meIsOwner = await roomRepo.isRoomOwner(joinedRoom.id, me.playerId);

  let selectedDeck = joinedRoom.selectedDeckId
    ? await deckRepo.getPlayerDeckById(joinedRoom.selectedDeckId)
    : null;
  if (!selectedDeck && joinedRoom.ownerPlayerId === me.playerId) {
    const fallbackDeck = await deckService.requireActiveDeck(me.playerId);
    await roomRepo.setSelectedDeckId(joinedRoom.id, fallbackDeck.id);
    selectedDeck = fallbackDeck;
  }

  const availableDecks = meIsOwner ? await deckRepo.listPlayerDecks(me.playerId) : [];

  return {
    room: {
      id: room.id,
      publicId: String(room.publicId),
      code: String(room.code ?? room.publicId),
      status: room.status,
      selectedDeck: selectedDeck
        ? {
            id: selectedDeck.id,
            name: selectedDeck.name,
            baseTemplateName: selectedDeck.baseTemplateName,
          }
        : null,
    },
    players: playerRows.map((p) => ({
      playerId: String(p.playerId),
      displayName: p.displayName,
      isOwner: p.isOwner,
    })),
    me: { playerId: me.playerId, isOwner: meIsOwner },
    availableDecks: availableDecks.map((deck) => ({
      id: deck.id,
      name: deck.name,
      isActive: deck.isActive,
      baseTemplateName: deck.baseTemplateName,
    })),
  };
}

export async function action(args: Route.ActionArgs) {
  const roomPublicId = args.params.roomID;
  if (!roomPublicId) throw new Response("roomID is required", { status: 400 });

  const dbClient = db({ DATABASE_URL: args.context.cloudflare.env.HYPERDRIVE.connectionString });
  const playerService = new PlayerService(
    new PlayerRepository(dbClient),
    args.context.cloudflare.env,
  );
  const me = await playerService.requirePlayer(args.request);
  const roomService = new RoomService(new RoomRepository(dbClient));
  const deckService = new DeckService(new DeckRepository(dbClient));

  const formData = await args.request.formData();
  const intent = String(formData.get("intent") ?? "");

  if (intent === "leave_room") {
    return await roomService.leaveRoomByPublicId(roomPublicId, me.playerId);
  }

  const roomRepo = new RoomRepository(dbClient);
  const room = await roomRepo.getRoomByIdentifier(roomPublicId);
  if (!room) throw new Response("Room not found", { status: 404 });
  const isOwner = await roomRepo.isRoomOwner(room.id, me.playerId);
  if (!isOwner) throw new Response("Forbidden", { status: 403 });

  if (intent === "select_deck") {
    const playerDeckId = String(formData.get("playerDeckId") ?? "");
    if (!playerDeckId) throw new Response("playerDeckId is required", { status: 400 });
    const deckRepo = new DeckRepository(dbClient);
    const ownedDeck = await deckRepo.getPlayerDeckForPlayer(me.playerId, playerDeckId);
    if (!ownedDeck) throw new Response("Deck not found", { status: 404 });

    await deckService.activateDeck(me.playerId, playerDeckId);
    await roomRepo.setSelectedDeckId(room.id, playerDeckId);
    throw redirect(href("/rooms/:roomID", { roomID: roomPublicId }));
  }

  if (intent !== "start_game") {
    throw new Response("Bad Request", { status: 400 });
  }

  await new GameService(dbClient).startGame(roomPublicId);
  throw redirect(href("/game/:roomID", { roomID: roomPublicId }));
}

export default function RoomRoute({ loaderData }: Route.ComponentProps) {
  const { room, players, me, availableDecks } = loaderData;
  const playerId = me.playerId;
  // 参加者は loader の値をそのまま使う（Realtime は再取得のきっかけだけに使う）
  const revalidator = useRevalidator();

  // Realtime購読（実装初期: 差分通知→再取得）
  const refresh = useCallback(() => {
    if (revalidator.state === "idle") revalidator.revalidate();
  }, [revalidator]);

  useEffect(() => {
    let channel: ReturnType<ReturnType<typeof supabaseBrowser>["channel"]> | null = null;
    try {
      const supabase = supabaseBrowser();
      channel = supabase
        .channel(`room:${room.id}`)
        .on(
          "postgres_changes",
          { event: "*", schema: "public", table: "room_players", filter: `room_id=eq.${room.id}` },
          () => refresh(),
        )
        .subscribe();
    } catch {
      // env 未設定など（ローカルで Supabase が無い場合）
    }
    return () => {
      channel?.unsubscribe();
    };
  }, [room.id, refresh]);

  const displayPlayers = players;

  return (
    <PageShell>
      <header className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs font-medium text-table-ink-muted">Room</p>
          <h1 className="truncate text-lg font-semibold tracking-tight sm:text-xl">
            Room #{room.code}
          </h1>
        </div>
        <div className="flex items-center gap-2">
          <Link to={href("/")}>
            <Button variant="secondary" size="sm" type="button">
              Home
            </Button>
          </Link>
          <Link to={href("/game/:roomID", { roomID: room.code })}>
            <Button variant="ghost" size="sm" type="button">
              Game
            </Button>
          </Link>
        </div>
      </header>

      <section className="mt-6 grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-table-ink">参加メンバー</h2>
              <p className="mt-1 text-sm text-table-ink-muted">最大5人（5人対戦まで）</p>
            </div>
            <div className="flex items-center gap-2">
              <Badge
                tone={
                  room.status === "waiting"
                    ? "success"
                    : room.status === "in_game"
                      ? "info"
                      : "neutral"
                }
              >
                {room.status === "waiting"
                  ? "募集中"
                  : room.status === "in_game"
                    ? "対戦中"
                    : "終了"}
              </Badge>
              <Badge tone="neutral">{displayPlayers.length}/5</Badge>
            </div>
          </CardHeader>

          <CardContent>
            {/* 5 席を常に表示し、空きは dashed で示す（Figma の席チップ） */}
            <ul className="grid grid-cols-5 gap-2" data-testid="seat-list">
              {SEAT_SLOTS.map((slot, i) => {
                const p = displayPlayers[i];
                if (!p) {
                  return (
                    <li
                      key={`empty-${slot}`}
                      className="flex h-[110px] flex-col items-center justify-center gap-2 rounded-list border border-dashed border-table-border bg-table-sunken text-[12px] text-table-ink-muted"
                    >
                      <span className="text-[10px] font-bold tracking-[0.08em]">SEAT {i + 1}</span>
                      空き
                    </li>
                  );
                }
                const isMe = p.playerId === playerId;
                return (
                  <li
                    key={p.playerId}
                    className={[
                      "flex h-[110px] flex-col items-center justify-center gap-2 rounded-list border px-2 text-center",
                      isMe
                        ? "border-2 border-table-accent bg-table-seat"
                        : "border-table-border bg-table-pill",
                    ].join(" ")}
                  >
                    {p.isOwner ? (
                      <span className="rounded-badge bg-table-pill px-2 py-0.5 text-[10px] font-bold tracking-[0.08em] text-table-accent">
                        HOST
                      </span>
                    ) : (
                      <span className="text-[10px] font-bold tracking-[0.08em] text-table-ink-muted">
                        SEAT {i + 1}
                      </span>
                    )}
                    <p className="w-full truncate text-[15px] font-bold text-table-ink">
                      {p.displayName}
                    </p>
                    {isMe ? <span className="text-[11px] text-table-accent">あなた</span> : null}
                  </li>
                );
              })}
            </ul>
          </CardContent>
        </Card>

        <div className="space-y-4">
          <InviteCard code={room.code} />

          <Card>
            <CardHeader>
              <h2 className="text-sm font-semibold text-table-ink">使用デッキ</h2>
              <p className="mt-1 text-sm text-table-ink-muted">この部屋で使うデッキ</p>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="rounded-btn bg-table-surface p-4 border border-table-border">
                {room.selectedDeck ? (
                  <>
                    <p className="text-sm font-semibold text-table-ink">{room.selectedDeck.name}</p>
                    <p className="mt-1 text-xs text-table-ink-muted">
                      ベース: {room.selectedDeck.baseTemplateName}
                    </p>
                  </>
                ) : (
                  <p className="text-sm text-table-ink-muted">デッキが未選択です。</p>
                )}
              </div>

              {me.isOwner ? (
                <div className="space-y-2">
                  {availableDecks.map((deck) => (
                    <Form method="post" key={deck.id}>
                      <input type="hidden" name="intent" value="select_deck" />
                      <input type="hidden" name="playerDeckId" value={deck.id} />
                      <Button
                        variant={room.selectedDeck?.id === deck.id ? "primary" : "secondary"}
                        className="w-full justify-between"
                        type="submit"
                        disabled={room.status !== "waiting"}
                      >
                        <span>{deck.name}</span>
                        <span className="text-xs opacity-80">{deck.baseTemplateName}</span>
                      </Button>
                    </Form>
                  ))}
                </div>
              ) : null}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <h2 className="text-sm font-semibold text-table-ink">操作</h2>
              <p className="mt-1 text-sm text-table-ink-muted">開始はオーナーのみ</p>
            </CardHeader>
            <CardContent className="space-y-3">
              <Form method="post" className="contents">
                <input type="hidden" name="intent" value="start_game" />
                <Button
                  variant="primary"
                  className="w-full"
                  type="submit"
                  disabled={
                    !me.isOwner ||
                    displayPlayers.length < 2 ||
                    room.status !== "waiting" ||
                    !room.selectedDeck
                  }
                >
                  ゲーム開始
                </Button>
              </Form>

              <Form method="post" className="contents">
                <input type="hidden" name="intent" value="leave_room" />
                <Button variant="secondary" className="w-full" type="submit">
                  退出
                </Button>
              </Form>

              <div className="rounded-btn bg-table-pill p-4 border border-table-border">
                <p className="text-xs text-table-ink-muted">
                  オーナーは使用デッキを選択してからゲームを開始できます。
                </p>
              </div>
            </CardContent>
          </Card>
        </div>
      </section>
    </PageShell>
  );
}
