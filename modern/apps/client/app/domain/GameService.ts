import { db } from "@packages/db/client.server";
import { gameEvents, games, players, rooms, uiEvents } from "@packages/db/schemas";
import { desc, eq, inArray, sql } from "drizzle-orm";
import type { AbilityDefinition } from "../game/abilities/AbilityTypes";
import { Game, makeInitialState } from "../game/domain/Game";
import type { GameCard, GameState } from "../game/domain/GameState";
import {
  isGameOverState,
  planFinishStats,
  planGameFinish,
  snapshotForFinish,
} from "../game/domain/gameFinish";
import { applyPlayerLeave } from "../game/domain/playerLeave";
import { MAX_EVENTS_PER_GAME, buildPlayLogs } from "../game/domain/playLogs";
import type { Route } from "../routes/game.$roomID/+types/route";
import { toIntentResponse } from "./intentErrors";
import { AbilityRepository } from "./repositories/AbilityRepository";
import { RoomRepository } from "./repositories/RoomRepository";
import { roomIdentifierCondition } from "./roomLookup";
import type { DrizzleDB, DrizzleTx } from "./types";

/** 固定デッキのテンプレート slug。デッキ選択 UI は廃止し、全員この1種類で対戦する。 */
export const FIXED_DECK_SLUG = "normal";

function shuffle<T>(arr: T[]): T[] {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j]!, arr[i]!];
  }
  return arr;
}

function assignAbilities(deck: GameCard[], pool: string[]): GameCard[] {
  shuffle(pool);
  for (const card of deck) {
    const name = pool.pop();
    if (!name) break;
    card.abilityName = name;
  }
  return deck;
}

export class GameService {
  static fromArgs(args: { env: Route.LoaderArgs["context"]["cloudflare"]["env"] }) {
    const dbClient = db({ DATABASE_URL: args.env.HYPERDRIVE.connectionString });
    return new GameService(dbClient);
  }

  constructor(private readonly dbClient: ReturnType<typeof db>) {}

  /**
   * ゲーム終了を 1 回だけ記録し、そのときだけ通算成績を加算する。
   *
   * - `game_finished` は `(game_id) where type='game_finished'` の一意インデックスへ
   *   `ON CONFLICT DO NOTHING` で入れる。既に記録済みなら INSERT は 0 行になり、
   *   加算もしない（同じゲームで二重に加算しない）。
   * - 加算は「記録できたとき」だけ。呼び出し側は必ず同じトランザクションで呼ぶ。
   * - `rooms.status` は待機へ戻し、同じメンバーで続けて遊べるようにする。
   */
  private async recordFinish(
    tx: DrizzleTx,
    args: {
      roomId: number;
      gameId: number;
      payload: {
        status: string;
        winnerPlayerId: string | null;
        drawReason: string | null;
        reason: string | null;
        /** 退出操作の action_id（ui_events と突合する）。 */
        actionId?: string | null;
      };
      roomStatus: "waiting" | "finished";
      nextState: GameState;
    },
  ): Promise<boolean> {
    await tx.update(rooms).set({ status: args.roomStatus }).where(eq(rooms.id, args.roomId));

    const inserted = await tx.execute(sql`
      INSERT INTO game_events (room_id, game_id, type, payload)
      VALUES (${args.roomId}::int, ${args.gameId}::int, 'game_finished', ${JSON.stringify(args.payload)}::jsonb)
      ON CONFLICT (game_id) WHERE type = 'game_finished' DO NOTHING
      RETURNING id
    `);
    const recorded = (inserted as unknown as unknown[]).length > 0;
    if (!recorded) return false;

    const stats = planFinishStats(args.nextState);
    if (stats.participantIds.length === 0) return true;

    await tx
      .update(players)
      .set({ gamesPlayed: sql`${players.gamesPlayed} + 1` })
      .where(inArray(players.id, stats.participantIds));
    if (stats.winnerPlayerId) {
      await tx
        .update(players)
        .set({ wins: sql`${players.wins} + 1` })
        .where(eq(players.id, stats.winnerPlayerId));
    }
    return true;
  }

  /**
   * 対戦を開始する。
   *
   * DB 往復は 2 回だけ:
   *   ① 部屋・参加者・アビリティ定義・固定デッキ（カード/アビリティ構成）を 1 ステートメントでまとめ読み
   *   ② ゲーム作成 + ルーム状態更新 + 開始イベントを 1 ステートメント（データ変更 CTE）で書き込み
   *
   * ①で部屋が無ければ 404、actorPlayerId を渡した場合はオーナー以外を 403 で弾く。
   */
  async startGame(roomPublicId: string, actorPlayerId?: string): Promise<GameState> {
    const actor = actorPlayerId ?? null;

    return this.dbClient.transaction(async (tx) => {
      const bundleRows = await tx.execute(sql`
        WITH r AS (
          SELECT id, selected_deck_id FROM rooms
          WHERE ${roomIdentifierCondition(roomPublicId)}
          LIMIT 1
        ),
        dt AS (
          SELECT id FROM deck_templates WHERE slug = ${FIXED_DECK_SLUG} LIMIT 1
        )
        SELECT
          (SELECT json_build_object('id', r.id, 'selectedDeckId', r.selected_deck_id) FROM r) AS room,
          (SELECT coalesce(json_agg(
                    json_build_object(
                      'playerId', rp.player_id,
                      'displayName', p.display_name,
                      'isOwner', rp.is_owner
                    ) ORDER BY rp.joined_at
                  ), '[]'::json)
             FROM room_players rp
             JOIN players p ON p.id = rp.player_id, r
            WHERE rp.room_id = r.id) AS players,
          (SELECT coalesce(json_agg(
                    json_build_object(
                      'name', a.name,
                      'title', a.title,
                      'canPlayRule', a.can_play_rule,
                      'onPlayEffects', a.on_play_effects,
                      'traitEffects', a.trait_effects
                    )
                  ), '[]'::json)
             FROM abilities a) AS abilities,
          (SELECT json_build_object('id', dt.id) FROM dt) AS deck_template,
          (SELECT coalesce(json_agg(
                    json_build_object('count', dtc.count, 'color', ct.color, 'number', ct.number)
                    ORDER BY ct.color, ct.number
                  ), '[]'::json)
             FROM deck_template_cards dtc
             JOIN card_templates ct ON ct.id = dtc.card_template_id, dt
            WHERE dtc.deck_template_id = dt.id) AS deck_cards,
          (SELECT coalesce(json_agg(
                    json_build_object('abilityName', dta.ability_name, 'count', dta.count)
                  ), '[]'::json)
             FROM deck_template_abilities dta, dt
            WHERE dta.deck_template_id = dt.id) AS deck_abilities
      `);

      const bundle = (
        bundleRows as unknown as Array<{
          room: { id: number; selectedDeckId: string | null } | null;
          players: Array<{ playerId: string; displayName: string; isOwner: boolean }>;
          abilities: Array<{
            name: string;
            title: string;
            canPlayRule: unknown;
            onPlayEffects: unknown;
            traitEffects: unknown;
          }>;
          deck_template: { id: string } | null;
          deck_cards: Array<{ count: number; color: string; number: number }>;
          deck_abilities: Array<{ abilityName: string; count: number }>;
        }>
      )[0];

      const room = bundle?.room ?? null;
      if (!room) throw new Response("Room not found", { status: 404 });

      const roomPlayerRows = bundle!.players.map((p) => ({
        playerId: p.playerId,
        displayName: p.displayName,
      }));

      // 開始はオーナーのみ（役割判定も ① の読み取りに含まれている）。
      if (actor && !bundle!.players.some((p) => p.playerId === actor && p.isOwner)) {
        throw new Response("Forbidden", { status: 403 });
      }

      if (roomPlayerRows.length < 2) throw new Response("Need at least 2 players", { status: 400 });

      if (!bundle!.deck_template) {
        throw new Response("固定デッキ（normal）が投入されていません", { status: 500 });
      }

      const abilityDefs: AbilityDefinition[] = bundle!.abilities.map((r) => ({
        name: r.name,
        title: r.title,
        canPlayRule: (r.canPlayRule as AbilityDefinition["canPlayRule"]) ?? null,
        onPlayEffects: (r.onPlayEffects as AbilityDefinition["onPlayEffects"]) ?? null,
        traitEffects: (r.traitEffects as AbilityDefinition["traitEffects"]) ?? null,
      }));

      // デッキは固定。room の selectedDeckId には依存せず、常にノーマル固定テンプレートを使う。
      let seq = 0;
      const deck: GameCard[] = [];
      for (const row of bundle!.deck_cards) {
        for (let i = 0; i < row.count; i++) {
          deck.push({
            id: `c_${seq++}`,
            color: row.color as GameCard["color"],
            number: row.number,
            abilityName: null,
          });
        }
      }

      const abilityPool: string[] = [];
      for (const a of bundle!.deck_abilities) {
        for (let i = 0; i < a.count; i++) abilityPool.push(a.abilityName);
      }

      shuffle(deck);
      assignAbilities(deck, abilityPool);
      const state = makeInitialState({ players: roomPlayerRows, deck });

      // ゲーム作成・ルーム状態・開始イベントは 1 ステートメント（データ変更 CTE は必ず実行される）。
      await tx.execute(sql`
        WITH g AS (
          INSERT INTO games (room_id, state)
          VALUES (${room.id}::int, ${JSON.stringify(state)}::jsonb)
          RETURNING id
        ),
        u AS (
          UPDATE rooms SET status = 'in_game' WHERE id = ${room.id}::int
          RETURNING 1
        ),
        e AS (
          INSERT INTO game_events (room_id, game_id, type, payload)
          SELECT ${room.id}::int, g.id, 'game_started', '{}'::jsonb FROM g
          RETURNING 1
        )
        SELECT id FROM g
      `);

      return state;
    });
  }

  async getGameByRoomPublicId(roomPublicId: string) {
    const roomRows = await this.dbClient
      .select({ id: rooms.id, publicId: rooms.publicId, code: rooms.code })
      .from(rooms)
      .where(roomIdentifierCondition(roomPublicId))
      .limit(1);
    const room = roomRows[0];
    if (!room) throw new Response("Room not found", { status: 404 });

    const gameRows = await this.dbClient
      .select({ id: games.id, state: games.state })
      .from(games)
      .where(eq(games.roomId, room.id))
      // 再戦では同じ部屋にゲームが複数ある。最新（＝いま遊んでいる）1 件だけを使う。
      .orderBy(desc(games.id))
      .limit(1);
    return { room, game: gameRows[0] ?? null };
  }

  async applyIntent(
    roomPublicId: string,
    actorPlayerId: string,
    intent:
      | {
          type: "play";
          cardId: string;
          targetCardId?: string;
          targetPlayerId?: string;
          actionId?: string;
          e2e?: boolean;
        }
      | { type: "draw"; actionId?: string; e2e?: boolean }
      | { type: "pass"; actionId?: string; e2e?: boolean },
  ) {
    // クライアントと同じ action_id を game_events / ui_events の両方に載せる。
    // クライアントが送らない場合も、ここで 1 つ発行して相関を保つ。
    const actionId =
      intent.actionId ?? (globalThis.crypto?.randomUUID?.() ?? `srv-${Date.now()}`);
    return this.dbClient.transaction(async (tx) => {
      const roomRows = await tx
        .select({ id: rooms.id })
        .from(rooms)
        .where(roomIdentifierCondition(roomPublicId))
        .limit(1);
      const room = roomRows[0];
      if (!room) throw new Response("Room not found", { status: 404 });

      const gameRows = await tx
        .select({ id: games.id, state: games.state })
        .from(games)
        .where(eq(games.roomId, room.id))
        // 再戦では同じ部屋にゲームが複数ある。最新（＝いま遊んでいる）1 件だけを使う。
        .orderBy(desc(games.id))
        .limit(1);
      const row = gameRows[0];
      if (!row) throw new Response("Game not started", { status: 400 });

      // 終了済みの試合には触らない。ドメイン側は無言の no-op なので、
      // ここで弾かないと card_played 等の幻イベントだけが記録される。
      // Game は row.state をその場で書き換えるため、比較用の写しをここで取る。
      const previousState = snapshotForFinish(row.state as GameState);
      if (isGameOverState(previousState)) return previousState;

      const abilityRepo = new AbilityRepository(tx as any);
      const abilityRows = await abilityRepo.listAll();
      const abilityDefs: AbilityDefinition[] = abilityRows.map((r: any) => ({
        name: r.name,
        title: r.title,
        canPlayRule: (r.canPlayRule as any) ?? null,
        onPlayEffects: (r.onPlayEffects as any) ?? null,
        traitEffects: (r.traitEffects as any) ?? null,
      }));

      const game = Game.from(row.state as any, abilityDefs);
      game.startTurn(); // trait on turn start (idempotent)

      try {
        if (intent.type === "draw") {
          game.draw(actorPlayerId, 1);
        } else if (intent.type === "pass") {
          game.pass(actorPlayerId);
        } else {
          game.playCard(actorPlayerId, intent.cardId, {
            targetCardId: intent.targetCardId,
            targetPlayerId: intent.targetPlayerId,
          });

        }
      } catch (error) {
        // ルール違反は 500 ではなく 400 で返し、画面に理由を出せるようにする。
        toIntentResponse(error);
      }

      const nextState = game.getState();
      await tx.update(games).set({ state: nextState }).where(eq(games.id, row.id));

      // 行動ログ（同一トランザクション）。seq は試合内の連番で、既存最大 + 1 から振る。
      const logStats = await tx
        .select({
          maxSeq: sql<number>`coalesce(max((payload->>'seq')::int), 0)`,
          total: sql<number>`count(*)`,
        })
        .from(gameEvents)
        .where(eq(gameEvents.gameId, row.id));
      const usedRows = Number(logStats[0]?.total ?? 0);
      const logInput = {
        previousState,
        nextState,
        actorPlayerId,
        intent:
          intent.type === "play"
            ? {
                type: "play" as const,
                cardId: intent.cardId,
                targetCardId: intent.targetCardId ?? null,
                targetPlayerId: intent.targetPlayerId ?? null,
              }
            : { type: intent.type },
        seqStart: Number(logStats[0]?.maxSeq ?? 0) + 1,
        actionId,
        e2e: intent.e2e ?? false,
      };
      const remaining = Math.max(0, MAX_EVENTS_PER_GAME - usedRows);
      const logRows = buildPlayLogs({ ...logInput, remaining });
      // 上限に達して書けなかった分は、落ちたこと自体を残す（黙って捨てない）。
      const intendedRows = buildPlayLogs({ ...logInput, remaining: Number.MAX_SAFE_INTEGER });
      const droppedAfterCap = Math.max(0, intendedRows.length - (usedRows + logRows.length > MAX_EVENTS_PER_GAME ? MAX_EVENTS_PER_GAME - usedRows : logRows.length));
      if (droppedAfterCap > 0 || (logRows.length === 0 && intendedRows.length > 0)) {
        // 1,000 行の上限に達した。以降の記録が欠けたことを明示する。
        await tx.insert(uiEvents).values({
          roomId: room.id,
          gameId: row.id,
          playerId: actorPlayerId,
          sessionId: intent.e2e ? "e2e" : null,
          screen: "game",
          controlId: "log_truncated",
          actionId,
          payload: {
            source: "server-intent",
            reason: "events_cap_reached",
            cap: MAX_EVENTS_PER_GAME,
            droppedAfterCap: Math.max(droppedAfterCap, intendedRows.length),
            intent: intent.type,
            e2e: intent.e2e ? true : undefined,
          },
        });
      }
      if (logRows.length > 0) {
        await tx.insert(gameEvents).values(
          logRows.map((log) => ({
            roomId: room.id,
            gameId: row.id,
            type: log.type,
            payload: log.payload,
          })),
        );
        // 押した操作そのものも ui_events に残し、同じ action_id で突合できるようにする。
        await tx.insert(uiEvents).values({
          roomId: room.id,
          gameId: row.id,
          playerId: actorPlayerId,
          sessionId: intent.e2e ? "e2e" : null,
          screen: "game",
          controlId:
            intent.type === "play" ? "play-card" : intent.type === "draw" ? "draw" : "pass",
          actionId,
          payload: {
            source: "server-intent",
            intent: intent.type,
            cardId: intent.type === "play" ? intent.cardId : null,
            targetCardId: intent.type === "play" ? (intent.targetCardId ?? null) : null,
            targetPlayerId: intent.type === "play" ? (intent.targetPlayerId ?? null) : null,
            handCountAfter: nextState.hands?.[actorPlayerId]?.length ?? null,
            e2e: intent.e2e ? true : undefined,
          },
        });
      }

      // 終了確定（勝者 or 引き分け）はルーム状態とイベントに残す。以前は games.state だけが更新され、
      // ルーム一覧もイベント欄も終了を反映していなかった。
      // game_finished の記録と通算成績（wins / games_played）の加算は同じトランザクションで 1 回だけ。
      const finish = planGameFinish(previousState, nextState);
      if (finish.shouldRecordFinish && finish.roomStatus && finish.payload) {
        await this.recordFinish(tx, {
          roomId: room.id,
          gameId: row.id,
          payload: finish.payload,
          roomStatus: finish.roomStatus,
          nextState,
        });
      }

      return nextState;
    });
  }

  /**
   * 対戦中（または終了後）の退出。ロビーへ戻す判断は route 側が行う。
   *
   * - 対戦が進行中で、退出者が参加者なら `applyPlayerLeave` を適用する
   *   （残り 1 人 → 不戦勝で終了、3 人以上 → 手番を飛ばして続行）
   * - 退出は `game_events.player_left` に残す。終了した場合は `game_finished` も記録する
   * - 参加行を削除し、0 人なら部屋を削除、ホストなら次の参加者へオーナーを移譲
   */
  async leaveGame(roomPublicId: string, playerId: string, actionId?: string): Promise<void> {
    await this.dbClient.transaction(async (tx) => {
      const roomRows = await tx
        .select({ id: rooms.id, ownerPlayerId: rooms.ownerPlayerId })
        .from(rooms)
        .where(roomIdentifierCondition(roomPublicId))
        .limit(1);
      const room = roomRows[0];
      if (!room) return;

      const gameRows = await tx
        .select({ id: games.id, state: games.state })
        .from(games)
        .where(eq(games.roomId, room.id))
        .orderBy(desc(games.id))
        .limit(1);
      const game = gameRows[0];

      if (game) {
        const previous = game.state as GameState;
        const leave = applyPlayerLeave(previous, playerId);

        if (leave) {
          await tx.update(games).set({ state: leave.state }).where(eq(games.id, game.id));
          await tx.insert(gameEvents).values({
            roomId: room.id,
            gameId: game.id,
            type: "player_left",
            payload: { playerId, displayName: leave.displayName, wasPlaying: true, actionId: actionId ?? null },
          });

          // 退出による不戦勝も、通常の上がりと同じく 1 回だけ成績へ加算する。
          const finish = planGameFinish(previous, leave.state);
          if (finish.shouldRecordFinish && finish.roomStatus && finish.payload) {
            await this.recordFinish(tx, {
              roomId: room.id,
              gameId: game.id,
              payload: { ...finish.payload, actionId: actionId ?? null },
              roomStatus: finish.roomStatus,
              nextState: leave.state,
            });
          }
        } else {
          // 終了済み・観戦者・退出済み: 対戦状態は変えず、退出だけ記録する。
          await tx.insert(gameEvents).values({
            roomId: room.id,
            gameId: game.id,
            type: "player_left",
            payload: { playerId, wasPlaying: false, actionId: actionId ?? null },
          });
        }
      }

      const roomRepo = new RoomRepository(tx as unknown as DrizzleDB);
      const wasSeatOwner = await roomRepo.removePlayer(room.id, playerId);
      const remaining = await roomRepo.listRoomPlayers(room.id);
      if (remaining.length === 0) {
        await roomRepo.deleteRoomById(room.id);
        return;
      }
      if (wasSeatOwner || room.ownerPlayerId === playerId) {
        const next = remaining[0];
        if (next) await roomRepo.assignOwner(room.id, next.playerId);
      }
    });
  }
}
