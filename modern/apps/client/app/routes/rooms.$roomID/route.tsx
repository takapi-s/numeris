import { db } from "@packages/db/client.server";
import { useCallback, useEffect } from "react";
import { Form, Link, href, redirect, useNavigate, useRevalidator } from "react-router";
import type { AudioCueID } from "../../audio/audioCue";
import { bgmPath, sfxPath } from "../../audio/engine";
import { InviteCard } from "../../components/game/InviteCard";
import { Button } from "../../components/ui/Button";
import { PageShell } from "../../components/ui/PageShell";
import { SiteHeader } from "../../components/ui/SiteHeader";
import { GameService } from "../../domain/GameService";
import { PlayerService } from "../../domain/PlayerService";
import { RoomService } from "../../domain/RoomService";
import { PlayerRepository } from "../../domain/repositories/PlayerRepository";
import { RoomRepository } from "../../domain/repositories/RoomRepository";
import { supabaseBrowser } from "../../lib/supabase.client";
import { uiLogger } from "../../lib/uiLog";
import { leaveRoomPhase } from "../../lib/uiEventPayloads";
import type { Route } from "./+types/route";

/** 5 席ぶんの固定スロット（key に index を使わない）。 */
const SEAT_SLOTS = ["seat-1", "seat-2", "seat-3", "seat-4", "seat-5"];

/** 対戦画面で鳴らす音（先読みの対象）。 */
const PRELOAD_CUES: AudioCueID[] = ["deal", "draw", "play", "ability", "win", "lose", "error"];

export const meta: Route.MetaFunction = () => [{ title: "Room" }];

type LoaderData = {
  room: {
    id: number;
    publicId: string;
    code: string;
    status: "waiting" | "in_game" | "finished";
  };
  players: Array<{ playerId: string; displayName: string; isOwner: boolean; wins: number }>;
  me: { playerId: string; isOwner: boolean };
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
  const roomRepo = new RoomRepository(dbClient);

  const room = await roomRepo.getRoomByIdentifier(roomPublicId);
  if (!room) throw new Response("Room not found", { status: 404 });

  const roomService = new RoomService(roomRepo);
  const joinedRoom = await roomService.joinRoomByPublicId(roomPublicId, me.playerId);

  // 参加していなければ参加（Supabase移行前提で、アクセス時に自動参加）
  const playerRows = await roomRepo.listRoomPlayers(joinedRoom.id);
  const meIsOwner = await roomRepo.isRoomOwner(joinedRoom.id, me.playerId);

  return {
    room: {
      id: room.id,
      publicId: String(room.publicId),
      code: String(room.code ?? room.publicId),
      status: room.status,
    },
    players: playerRows.map((p) => ({
      playerId: String(p.playerId),
      displayName: p.displayName,
      isOwner: p.isOwner,
      // 通算勝利数（席の名前の横に「勝利 N」で出す）。未取得の行は 0。
      wins: Number(p.wins ?? 0),
    })),
    me: { playerId: me.playerId, isOwner: meIsOwner },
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

  const formData = await args.request.formData();
  const intent = String(formData.get("intent") ?? "");

  if (intent === "leave_room") {
    return await roomService.leaveRoomByPublicId(roomPublicId, me.playerId);
  }

  if (intent !== "start_game") {
    throw new Response("Bad Request", { status: 400 });
  }

  // 部屋の存在確認とオーナー判定は startGame の 1 ステートメントに含める（往復を増やさない）。
  await new GameService(dbClient).startGame(roomPublicId, me.playerId);
  throw redirect(href("/game/:roomID", { roomID: roomPublicId }));
}

export default function RoomRoute({ loaderData }: Route.ComponentProps) {
  const { room, players, me } = loaderData;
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
        .on(
          "postgres_changes",
          { event: "UPDATE", schema: "public", table: "rooms", filter: `id=eq.${room.id}` },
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

  // 参加者が揃ってオーナーが開始したら、待機中の全員をゲーム画面へ移す。
  // Realtime（rooms.status）を主、3秒ポーリングを保険にする。
  const navigate = useNavigate();
  useEffect(() => {
    if (room.status === "in_game") {
      navigate(href("/game/:roomID", { roomID: room.code }));
    }
  }, [room.status, room.code, navigate]);

  // 対戦画面で使う音源を先にブラウザキャッシュへ載せる。
  // 音源が未配置でも 404 で終わるだけで、画面は落とさない。
  useEffect(() => {
    const urls = [bgmPath(), ...PRELOAD_CUES.map((id) => sfxPath(id))];
    for (const url of urls) void fetch(url).catch(() => undefined);
  }, []);

  useEffect(() => {
    if (room.status === "in_game") return;
    let cancelled = false;

    const check = async () => {
      try {
        const supabase = supabaseBrowser();
        const { data } = await supabase.from("rooms").select("status").eq("id", room.id).limit(1);
        if (cancelled) return;
        const rows = (data ?? []) as Array<{ status?: string }>;
        if (rows[0]?.status === "in_game") refresh();
      } catch {
        // env 未設定など
      }
    };

    const timer = window.setInterval(check, 3000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [room.status, room.id, refresh]);

  const displayPlayers = players;

  /** 待機室の操作ログ。試合前なので game_id は null。 */
  const logRoomUi = (controlId: string, payload: Record<string, unknown> = {}) => {
    uiLogger().log({
      screen: "room",
      controlId,
      actionId: uiLogger().newActionId(),
      roomId: room.id,
      gameId: null,
      payload,
    });
  };

  return (
    <PageShell>
      <SiteHeader
        screen="room"
        roomId={room.id}
        playerName={displayPlayers.find((p) => p.playerId === playerId)?.displayName}
        trailing={
          <Link
            to={href("/game/:roomID", { roomID: room.code })}
            className="text-[13px] text-table-ink-muted underline decoration-table-border underline-offset-4 hover:text-table-ink"
          >
            卓を見る
          </Link>
        }
      />

      <section className="mt-8 grid gap-10 lg:grid-cols-[minmax(0,1fr)_16rem]">
        <div>
          <div className="flex items-baseline justify-between gap-3">
            <h1 className="font-display text-[32px] tracking-[0.14em] text-table-ink">{room.code}</h1>
            <p className="text-[13px] text-table-ink-muted">
              {room.status === "waiting" ? "募集中" : room.status === "in_game" ? "対戦中" : "終了"}
              {" · "}
              {displayPlayers.length}/5人
            </p>
          </div>
          <p className="mt-2 text-[14px] text-table-ink-muted">
            全員が同じ60枚で対戦します。赤・緑・青の0〜9が各2枚です。
          </p>

          <ul className="mt-6 divide-y divide-table-border border-y border-table-border" data-testid="seat-list">
            {SEAT_SLOTS.map((slot, i) => {
              const p = displayPlayers[i];
              if (!p) {
                return (
                  <li
                    key={`empty-${slot}`}
                    className="flex items-baseline justify-between gap-3 py-3 text-[14px] text-table-ink-muted"
                  >
                    <span>席 {i + 1}</span>
                    <span>空き</span>
                  </li>
                );
              }
              const isMe = p.playerId === playerId;
              return (
                <li key={p.playerId} className="flex items-baseline justify-between gap-3 py-3">
                  <div className="min-w-0">
                    <p className="truncate text-[16px] text-table-ink">
                      {p.displayName}
                      {isMe ? <span className="ml-2 text-[12px] text-table-accent">あなた</span> : null}
                    </p>
                    <p className="mt-0.5 text-[12px] text-table-ink-muted">
                      {p.isOwner ? "ホスト" : `席 ${i + 1}`}
                      {" · "}
                      <span data-testid="seat-wins">{`勝利 ${p.wins}`}</span>
                    </p>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>

        <div>
          <InviteCard code={room.code} />

          <div className="mt-6 space-y-3">
            <Form method="post" className="contents">
              <input type="hidden" name="intent" value="start_game" />
              <Button
                variant="primary"
                className="w-full rounded-none"
                type="submit"
                onClick={() => logRoomUi("start-game", { playerCount: displayPlayers.length })}
                disabled={!me.isOwner || displayPlayers.length < 2 || room.status !== "waiting"}
              >
                はじめる
              </Button>
            </Form>

            <Form method="post" className="contents">
              <input type="hidden" name="intent" value="leave_room" />
              <Button
                variant="secondary"
                className="w-full rounded-none"
                type="submit"
                onClick={() =>
                  logRoomUi("leave-room", {
                    phase: leaveRoomPhase(room.status === "in_game" ? "playing" : null),
                  })
                }
              >
                卓を出る
              </Button>
            </Form>

            <p className="text-[12px] leading-relaxed text-table-ink-muted">
              2人そろえば、ホストが始められます。
            </p>
          </div>
        </div>
      </section>
    </PageShell>
  );
}
