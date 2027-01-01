import { db } from "@packages/db/client.server";
import { useCallback, useEffect } from "react";
import { Form, Link, href, redirect, useNavigate, useRevalidator } from "react-router";
import type { AudioCueID } from "../../audio/audioCue";
import { bgmPath, sfxPath } from "../../audio/engine";
import { BgmToggle } from "../../components/audio/BgmToggle";
import { InviteCard } from "../../components/game/InviteCard";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { Card, CardContent, CardHeader } from "../../components/ui/Card";
import { PageShell } from "../../components/ui/PageShell";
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
      <header className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs font-medium text-table-ink-muted">Room</p>
          <h1 className="truncate text-lg font-semibold tracking-tight sm:text-xl">
            Room #{room.code}
          </h1>
        </div>
        <div className="flex items-center gap-2">
          <BgmToggle screen="room" roomId={room.id} />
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
                    <span
                      className="rounded-chip bg-table-sunken px-2 py-0.5 text-[10px] font-bold text-table-ink-muted"
                      data-testid="seat-wins"
                    >
                      {`勝利 ${p.wins}`}
                    </span>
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
              <h2 className="text-sm font-semibold text-table-ink">デッキ</h2>
              <p className="mt-1 text-sm text-table-ink-muted">全員が同じ固定デッキで対戦します</p>
            </CardHeader>
            <CardContent>
              <div className="rounded-btn border border-table-border bg-table-surface p-4">
                <p className="text-sm font-semibold text-table-ink">ノーマルデッキ（固定）</p>
                <p className="mt-1 text-xs text-table-ink-muted">
                  赤・緑・青 × 0〜9 を各2枚の60枚。選択・編集はできません。
                </p>
              </div>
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
                  onClick={() => logRoomUi("start-game", { playerCount: displayPlayers.length })}
                  disabled={!me.isOwner || displayPlayers.length < 2 || room.status !== "waiting"}
                >
                  ゲーム開始
                </Button>
              </Form>

              <Form method="post" className="contents">
                <input type="hidden" name="intent" value="leave_room" />
                <Button
                  variant="secondary"
                  className="w-full"
                  type="submit"
                  onClick={() =>
                    logRoomUi("leave-room", {
                      phase: leaveRoomPhase(room.status === "in_game" ? "playing" : null),
                    })
                  }
                >
                  退出
                </Button>
              </Form>

              <div className="rounded-btn bg-table-pill p-4 border border-table-border">
                <p className="text-xs text-table-ink-muted">
                  2人以上そろえばオーナーが開始できます。デッキは全員ノーマル固定です。
                </p>
              </div>
            </CardContent>
          </Card>
        </div>
      </section>
    </PageShell>
  );
}
