import { db } from "@packages/db/client.server";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Form, Link, data, href, useNavigation, useRevalidator, useSubmit } from "react-router";
import { GameTableSkeleton } from "../../components/game/GameTableSkeleton";
import { OpponentSeat } from "../../components/game/OpponentSeat";
import { PlayingCard } from "../../components/game/PlayingCard";
import { ResultPanel } from "../../components/game/ResultPanel";
import { Pill } from "../../components/ui/Pill";
import { GameService } from "../../domain/GameService";
import { PlayerService } from "../../domain/PlayerService";
import { AbilityRepository } from "../../domain/repositories/AbilityRepository";
import { PlayerRepository } from "../../domain/repositories/PlayerRepository";
import type { AbilityDefinition } from "../../game/abilities/AbilityTypes";
import {
  ABILITY_GROUPS,
  ABILITY_NOTES,
  abilityDescription,
  abilityTextOf,
} from "../../game/abilities/abilityText";
import type { GameCard, GameState } from "../../game/domain/GameState";
import {
  ANIM,
  type Rect,
  drawDuration,
  drawFlight,
  motionPreference,
  revealDelayMs,
  startSequenceMs,
} from "../../game/domain/animation";
import { dropTargetFor, isDragStarted, isOverDropZone } from "../../game/domain/dragPlay";
import { describeGameResult } from "../../game/domain/gameResult";
import { describeGameTable } from "../../game/domain/gameTableView";
import { describeHand, playableHint } from "../../game/domain/handView";
import { supabaseBrowser } from "../../lib/supabase.client";
import type { Route } from "./+types/route";

export const meta: Route.MetaFunction = () => [{ title: "TABLE" }];

/** フォーム未送信の項目を undefined として扱う（空文字を対象IDにしない）。 */
function optionalFormValue(value: FormDataEntryValue | null): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

type LoaderData = {
  room: { id: number; publicId: string; code: string };
  game: { id: number; state: GameState } | null;
  me: { playerId: string; displayName: string };
  abilities: AbilityDefinition[];
};

/** 引くアニメの1回分。座標は viewport 基準（fixed のオーバーレイに置く）。 */
type DrawFlight = { key: number; from: Rect; to: Rect };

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

  // 手札の「出せる/出せない」を押す前に見せるため、アビリティ定義も画面へ渡す。
  const abilityRows = await new AbilityRepository(dbClient as never).listAll();
  const abilities: AbilityDefinition[] = abilityRows.map((r) => ({
    name: r.name,
    title: r.title,
    canPlayRule: (r.canPlayRule as AbilityDefinition["canPlayRule"]) ?? null,
    onPlayEffects: (r.onPlayEffects as AbilityDefinition["onPlayEffects"]) ?? null,
    traitEffects: (r.traitEffects as AbilityDefinition["traitEffects"]) ?? null,
  }));

  return {
    room: {
      id: room.id,
      publicId: String(room.publicId),
      code: String(room.code ?? room.publicId),
    },
    game: game ? { id: game.id, state: game.state as GameState } : null,
    me,
    abilities,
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
      if (!cardId) throw new Response("カードを選んでください", { status: 400 });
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
      // サーバーの日本語文言をそのまま出す（クライアントで文言を作らない）
      return data({ error: await error.text() }, { status: 400 });
    }
    throw error;
  }
}

/**
 * 相手席の配置（2人=上1 / 3人=上2 / 4人=上2+左右1 / 5人=上2+左右2）。
 * 上席は卓の外（卓の上端 y=132 より上）に置き、場札とも 16px 以上離す。
 */
function seatPosition(index: number, total: number): { left: number; top: number } | null {
  if (total === 1) return { left: 538, top: 8 };
  const tops = [
    { left: 396, top: 8 },
    { left: 680, top: 8 },
  ];
  if (index < 2) return tops[index] ?? null;
  if (index === 2) return { left: 4, top: 238 };
  return { left: 1140, top: 238 };
}

/**
 * 1440×900 のステージを viewport に等比で収める。
 * 絶対座標のレイアウトをそのまま使い、レターボックスで余白を出す。
 */
function useStageScale() {
  const [scale, setScale] = useState(1);
  useEffect(() => {
    const update = () => {
      setScale(Math.min(window.innerWidth / 1440, window.innerHeight / 900));
    };
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);
  return scale;
}

export default function GameRoute({ loaderData, actionData }: Route.ComponentProps) {
  const { room, game, me, abilities } = loaderData;
  const revalidator = useRevalidator();
  const navigation = useNavigation();
  const stageScale = useStageScale();
  const state = game?.state ?? null;

  const [selectedCardId, setSelectedCardId] = useState<string | null>(null);
  const [targetPlayerId, setTargetPlayerId] = useState<string | null>(null);
  const [targetCardId, setTargetCardId] = useState<string | null>(null);
  const [showRules, setShowRules] = useState(false);
  const submit = useSubmit();
  const [drag, setDrag] = useState<{ id: string; lift: number } | null>(null);
  const prevHandIds = useRef<string[]>([]);
  const prevAbility = useRef<Record<string, string | null>>({});
  const prevDiscardId = useRef<string | null>(null);
  const [enteringIds, setEnteringIds] = useState<string[]>([]);
  const [flippingIds, setFlippingIds] = useState<string[]>([]);
  const [discardAnim, setDiscardAnim] = useState(false);
  const [dealing, setDealing] = useState(Boolean(game));
  // 配布: 0 → 1 → … → 手札枚数。setTimeout の 70ms 刻みで増やす。
  const [dealCount, setDealCount] = useState(0);
  const [revealingIds, setRevealingIds] = useState<string[]>([]);
  // 引く: 山札→手札の飛翔と着地。
  const [deckPress, setDeckPress] = useState(false);
  const [deckOverride, setDeckOverride] = useState<number | null>(null);
  const [flight, setFlight] = useState<DrawFlight | null>(null);
  const [heldIds, setHeldIds] = useState<string[]>([]);
  const [expandIds, setExpandIds] = useState<string[]>([]);
  const deckTopRef = useRef<HTMLDivElement | null>(null);
  const handPanelRef = useRef<HTMLDivElement | null>(null);
  const flightElRef = useRef<HTMLDivElement | null>(null);
  const flightRef = useRef<{ done: boolean } | null>(null);
  const flightTimerRef = useRef<number | null>(null);
  const heldRef = useRef<string[]>([]);
  const landingRef = useRef(false);
  // 掴んだ位置は再描画に使わないので ref に持つ（state にすると pointermove ごとに stale になる）。
  const dragStartRef = useRef<{ id: string; startY: number } | null>(null);
  // ドラッグとして処理した直後の click を 1 回だけ捨てる（選択のトグルと二重に走らせない）。
  const suppressClickRef = useRef(false);
  const [optimistic, setOptimistic] = useState<{ removedId: string; top: GameCard } | null>(null);
  const [everLoaded, setEverLoaded] = useState(Boolean(game));

  const actionError =
    actionData && typeof actionData === "object" && "error" in actionData
      ? String((actionData as { error: unknown }).error)
      : null;

  const abilitiesByName = useMemo(() => new Map(abilities.map((a) => [a.name, a])), [abilities]);
  const table = useMemo(() => describeGameTable(state, me.playerId), [state, me.playerId]);
  const result = useMemo(() => describeGameResult(state, me.playerId), [state, me.playerId]);
  const hand = useMemo(
    () => describeHand(state, me.playerId, abilitiesByName),
    [state, me.playerId, abilitiesByName],
  );

  const handView = optimistic ? hand.filter((h) => h.card.id !== optimistic.removedId) : hand;
  // 配布中は 0 → 1 → … → 手札枚数 と増やす（最初から全枚数を描画しない）。
  const dealtHand = dealing ? handView.slice(0, dealCount) : handView;
  // 引いた瞬間に山札の残数を減らす（楽観的）。実データが追いついたら解除する。
  const deckCountView = deckOverride ?? table.deckCount;
  const discardTopView = optimistic ? optimistic.top : table.discardTop;
  const selected = hand.find((h) => h.card.id === selectedCardId) ?? null;
  const selectedIndex = selected ? handView.findIndex((h) => h.card.id === selected.card.id) : -1;
  const playableCount = handView.filter((h) => h.playable).length;
  // 「出す」は選択中だけ手札の近く（選んだカードの真下）へ移す。未選択は従来の右側。
  const ctaLeft =
    selectedIndex >= 0 ? Math.min(1094, Math.max(12, 306 + selectedIndex * 86 + 51 - 119)) : 1078;
  const ctaTop = selectedIndex >= 0 ? 228 : 58;
  const ctaHeightClass = selectedIndex >= 0 ? "h-[48px]" : "h-[56px]";

  /** カードを出す（ドラッグのドロップ・ダブルクリック・Enter）。対象選択が必要なら2段目へ。 */
  const playCard = (card: (typeof hand)[number]) => {
    if (!card.playable || !result.canAct) return;
    if (card.requirement) {
      setSelectedCardId(card.card.id);
      setTargetPlayerId(null);
      setTargetCardId(null);
      return;
    }
    setOptimistic({ removedId: card.card.id, top: card.card });
    submit(
      { intent: "play", cardId: card.card.id, targetCardId: "", targetPlayerId: "" },
      {
        method: "post",
      },
    );
  };
  const requirement = selected?.requirement ?? null;
  // giveCard は「相手 → カード」の2ステップ。それ以外の対象選択は1ステップ。
  const needsPlayer = requirement === "playerThenCard" && !targetPlayerId;
  const needsCard =
    requirement === "card" || (requirement === "playerThenCard" && Boolean(targetPlayerId));
  const stepLabel =
    requirement === "playerThenCard"
      ? targetPlayerId
        ? "2 / 2"
        : "1 / 2"
      : requirement === "card"
        ? "1 / 1"
        : null;
  const readyToPlay =
    Boolean(selected?.playable) &&
    result.canAct &&
    (!requirement ||
      (requirement === "card" ? Boolean(targetCardId) : Boolean(targetPlayerId && targetCardId)));
  const opponents = table.opponents;
  const playerCount = state?.players?.length ?? 1;

  // Realtime: イベントが増えたら loader を取り直して盤面を更新する。
  const refresh = useCallback(() => {
    if (revalidator.state === "idle") revalidator.revalidate();
  }, [revalidator]);

  /** 着地: 飛翔のオーバーレイを畳み、届いた札を幅0から開く。 */
  const landDraw = useCallback((ids: string[]) => {
    if (flightTimerRef.current !== null) {
      window.clearTimeout(flightTimerRef.current);
      flightTimerRef.current = null;
    }
    flightRef.current = null;
    heldRef.current = [];
    setHeldIds([]);
    setFlight(null);
    if (ids.length > 0) {
      setExpandIds(ids);
      window.setTimeout(() => setExpandIds([]), ANIM.slotExpand + 80);
    }
  }, []);

  /**
   * 引く: 山札の一番上のカードから手札の末尾スロットへ飛ばす。
   * 発車と同時に山札を沈め、残数も1減らす（楽観的）。
   */
  const startDrawFlight = useCallback(() => {
    if (dealing) return;
    const deckEl = deckTopRef.current;
    const panelEl = handPanelRef.current;
    if (!deckEl || !panelEl) return;
    const from = deckEl.getBoundingClientRect();
    const panel = panelEl.getBoundingClientRect();
    // 手札パネルは 1440×900 のステージ座標で 1344 幅。実寸との比でスロット座標を出す。
    const scale = panel.width > 0 ? panel.width / 1344 : 1;
    // カードの left/top は“枠の内側”基準なので、1px の border ぶんを足す。
    const originX = panel.left + panelEl.clientLeft * scale;
    const originY = panel.top + panelEl.clientTop * scale;
    const slotIndex = handView.length;
    setDeckPress(true);
    window.setTimeout(() => setDeckPress(false), ANIM.deckPress);
    setDeckOverride(Math.max(0, table.deckCount - 1));
    flightRef.current = { done: false };
    landingRef.current = false;
    setFlight({
      key: Date.now(),
      from: { x: from.left, y: from.top, width: from.width, height: from.height },
      to: {
        x: originX + (306 + slotIndex * 86) * scale,
        y: originY + 46 * scale,
        width: 102 * scale,
        height: 146 * scale,
      },
    });
  }, [dealing, handView.length, table.deckCount]);

  // 山札→手札の飛翔。着地は「カードが届いた」か「飛び終わった」の遅い方に合わせる。
  useEffect(() => {
    if (!flight) return;
    const el = flightElRef.current;
    if (!el) return;
    // 応答が遅いときにカード裏が残り続けないよう、上限で必ず畳む。
    flightTimerRef.current = window.setTimeout(() => {
      if (flightRef.current) landDraw(heldRef.current);
    }, 1200);
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    if (drawDuration(motionPreference(reduced)) === 0) {
      flightRef.current = { done: true };
      landingRef.current = true;
      landDraw(heldRef.current);
      return;
    }
    const anim = el.animate(drawFlight(flight.from, flight.to), {
      duration: ANIM.draw,
      easing: "ease-out",
      fill: "both",
    });
    anim.onfinish = () => {
      flightRef.current = { done: true };
      landingRef.current = true;
      window.setTimeout(() => {
        landingRef.current = false;
      }, 600);
      if (heldRef.current.length > 0) landDraw(heldRef.current);
    };
  }, [flight, landDraw]);

  // 楽観的に減らした山札の残数を、実データが追いついた時点で解除する。
  useEffect(() => {
    if (deckOverride === null) return;
    if (table.deckCount <= deckOverride) setDeckOverride(null);
  }, [table.deckCount, deckOverride]);

  useEffect(() => {
    let channel: ReturnType<ReturnType<typeof supabaseBrowser>["channel"]> | null = null;
    try {
      const supabase = supabaseBrowser();
      channel = supabase
        .channel(`game:${room.id}`)
        .on(
          "postgres_changes",
          { event: "*", schema: "public", table: "game_events", filter: `room_id=eq.${room.id}` },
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

  // 差分検出: 新しいカード / 中身が変わったカード / 捨て札の入れ替わり。
  // 引いたカードは飛翔の着地に合わせて出す（飛んでいる間は隠す）。
  useEffect(() => {
    if (!state) return;
    const mine = state.hands?.[me.playerId] ?? [];
    const ids = mine.map((c) => c.id);
    const prev = prevHandIds.current;
    const added = prev.length === 0 ? [] : ids.filter((id) => !prev.includes(id));

    if (added.length > 0 && flightRef.current && !flightRef.current.done) {
      // 飛んでいる最中に届いた → 着地まで隠しておく（二重表示にしない）。
      heldRef.current = Array.from(new Set([...heldRef.current, ...added]));
      setHeldIds(heldRef.current);
      setEnteringIds([]);
    } else if (added.length > 0 && flightRef.current) {
      setEnteringIds([]);
      landDraw(added);
    } else if (added.length > 0 && landingRef.current) {
      // 飛び終わった直後に届いた → 幅0から開く。
      setEnteringIds([]);
      setExpandIds(added);
      window.setTimeout(() => setExpandIds([]), ANIM.slotExpand + 80);
    } else {
      setEnteringIds(added);
    }

    const abilities: Record<string, string | null> = {};
    for (const card of mine) abilities[card.id] = card.abilityName ?? null;
    setFlippingIds(
      Object.keys(abilities).filter(
        (id) => prevAbility.current[id] !== undefined && prevAbility.current[id] !== abilities[id],
      ),
    );
    prevAbility.current = abilities;
    prevHandIds.current = ids;

    const topId = (state.discardPile?.[0]?.id as string | undefined) ?? null;
    setDiscardAnim(Boolean(prevDiscardId.current && topId && topId !== prevDiscardId.current));
    prevDiscardId.current = topId;
  }, [state, me.playerId]);

  // 開始演出: 配布は 70ms 刻みで 0→1→…→7、配り終わったら1枚40msずつ表返し。
  // rAF ではなく setTimeout で進める（非アクティブタブでも止まらない）。
  useEffect(() => {
    if (!game) return;
    const mine = game.state.hands?.[me.playerId] ?? [];
    const total = mine.length;
    const ids = mine.map((c) => c.id);
    const timers: number[] = [];
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    if (reduced || total === 0) {
      setDealCount(total);
      setRevealingIds([]);
      setDealing(false);
      return;
    }
    setDealing(true);
    setDealCount(0);
    setRevealingIds([]);
    for (let i = 1; i <= total; i += 1) {
      timers.push(window.setTimeout(() => setDealCount(i), i * ANIM.deal));
    }
    ids.forEach((id, index) => {
      timers.push(
        window.setTimeout(
          () => {
            setRevealingIds((cur) => (cur.includes(id) ? cur : [...cur, id]));
          },
          revealDelayMs(total, index),
        ),
      );
    });
    timers.push(
      window.setTimeout(() => {
        setDealCount(total);
        setRevealingIds([]);
        setDealing(false);
      }, startSequenceMs(total)),
    );
    return () => {
      for (const timer of timers) window.clearTimeout(timer);
    };
  }, [game?.id, me.playerId]);
  // 初回ロードだけ全画面スケルトンを出す。
  // 解除は navigation が idle に戻ってから。actionData の到着だけで解除すると
  // 再検証の loader 応答が届く前の 1 フレームだけ古い手札が出て、カードが戻って見える。
  useEffect(() => {
    if (game?.state) setEverLoaded(true);
    if (navigation.state === "idle") {
      setOptimistic(null);
      // 引く演出の楽観的な残数は、送信が終わって実データが届いた時点で解除する。
      setDeckOverride(null);
      // 出したカード・渡したカードは手札から消えるので、その id が残った選択状態を解除する。
      // 選択の途中（対象を選んでいる最中）はカードが手札に残るため解除しない。
      if (!actionError) {
        const inHand = (id: string | null) => Boolean(id && hand.some((h) => h.card.id === id));
        if (selectedCardId && !inHand(selectedCardId)) {
          setSelectedCardId(null);
          setTargetPlayerId(null);
          setTargetCardId(null);
        } else if (targetCardId && !inHand(targetCardId)) {
          setTargetCardId(null);
        }
      }
    }
  }, [game?.state, actionData, navigation.state, actionError, hand, selectedCardId, targetCardId]);

  // Esc はキャンセル。2ステップ目の Esc は相手選択に戻る（選択は破棄しない）。

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (drag || dragStartRef.current) {
        // 掴んだまま Esc を押したら、その pointerup では出さない。
        dragStartRef.current = null;
        suppressClickRef.current = true;
        setDrag(null);
      }
      if (targetCardId) setTargetCardId(null);
      else if (targetPlayerId) setTargetPlayerId(null);
      else if (selectedCardId) setSelectedCardId(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [drag, targetCardId, targetPlayerId, selectedCardId]);

  const deckEmpty = table.deckCount === 0;
  const discardEmpty = table.discardCount === 0;
  const canDrawNow = Boolean(game) && result.canAct && !state?.hasDrawnThisTurn && !deckEmpty;
  const drawLabel = state?.hasDrawnThisTurn || deckEmpty ? "引けません" : "引く";
  const drawReason = !game
    ? null
    : state?.hasDrawnThisTurn
      ? "このターンは引きました"
      : deckEmpty
        ? "山札が空です"
        : !result.canAct
          ? "相手の手番です"
          : null;

  const guideMessage = (() => {
    if (result.isOver) return "対戦は終了しました。下のパネルから結果を確認できます。";
    if (!game) return "対戦相手が揃ったら開始してください。";
    if (!table.isViewerTurn) {
      return `${table.currentTurnDisplayName ?? "相手"} さんの手番です。`;
    }
    if (deckEmpty && discardEmpty) {
      return "山札も捨て札も空です。引けませんが、カードは出せます（対戦は続きます）。";
    }
    if (deckEmpty) {
      return "山札を切り直します（捨て札を全部シャッフルして新しい山札にします）。";
    }
    return "あなたの手番です。手札からカードを選んで出してください。";
  })();

  return (
    <div className="flex h-dvh w-full items-center justify-center overflow-hidden bg-table-bg text-table-ink">
      <div
        className="relative shrink-0 bg-table-bg"
        data-dragging={drag ? "true" : undefined}
        style={{
          width: 1440,
          height: 900,
          transform: `scale(${stageScale})`,
          transformOrigin: "center center",
        }}
      >
        <header className="mx-auto flex h-[88px] w-full max-w-[1440px] items-center px-12">
          <div className="flex items-baseline gap-4">
            <span className="text-[23px] font-bold leading-none text-table-accent">TABLE</span>
            <span className="text-[12px] font-medium text-table-ink-muted">numeris</span>
          </div>
          <div className="flex flex-1 justify-center">
            <Pill tone="panel" className="w-[322px]" data-testid="room-code">
              {`ROOM  ${room.code}   /   ${playerCount}人で対戦中`}
            </Pill>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setShowRules((v) => !v)}
              className="h-[38px] w-[84px] rounded-btn border border-table-border text-[13px] font-medium text-table-ink hover:bg-table-pill"
            >
              ルール
            </button>
            <Link
              to={href("/")}
              className="inline-flex h-[38px] w-[110px] items-center justify-center rounded-btn border border-table-border text-[13px] font-medium text-table-ink hover:bg-table-pill"
            >
              退出
            </Link>
          </div>
        </header>
        <div className="mx-auto w-full max-w-[1440px] px-12">
          <div className="h-px w-full bg-table-border" />
        </div>

        <main className="mx-auto w-full max-w-[1440px] px-12">
          <div className="relative h-[500px] w-full">
            {/* 卓（カプセル）844×342。上席を卓の外へ出したぶん、卓は y=132 から。 */}
            <div
              className="absolute"
              style={{
                left: 202,
                top: 126,
                width: 844,
                height: 342,
                background: "var(--color-table-felt)",
                borderRadius: 171,
                border: "1px solid var(--color-table-felt-line)",
              }}
            >
              <div
                className="absolute"
                style={{
                  left: 15,
                  top: 15,
                  width: 814,
                  height: 312,
                  borderRadius: 156,
                  border: "1px solid var(--color-table-felt-in)",
                }}
              />
            </div>

            {/* 相手席 */}
            {opponents.map((o, i) => {
              const pos = seatPosition(i, opponents.length);
              if (!pos) return null;
              return (
                <div key={o.playerId} className="absolute z-20" style={pos}>
                  <OpponentSeat
                    displayName={o.displayName}
                    handCount={o.handCount}
                    isTurn={o.playerId === table.currentTurnPlayerId}
                    placement={i < 2 ? "top" : "side"}
                    selectable={needsPlayer && result.canAct}
                    onSelect={() => setTargetPlayerId(o.playerId)}
                  />
                </div>
              );
            })}

            {/* 手番ピル 224×34（卓の内側・上席と重ならない位置） */}
            {game ? (
              <div
                className="absolute z-30 flex items-center justify-center rounded-pill bg-table-accent text-[14px] font-bold text-table-accent-ink"
                style={{ left: 560, top: 138, width: 224, height: 34 }}
                data-testid="turn-pill"
              >
                {table.isViewerTurn
                  ? "あなたの手番"
                  : `${table.currentTurnDisplayName ?? "相手"} の手番`}
              </div>
            ) : null}

            <span
              className="absolute z-10 text-[12px] font-medium text-table-ink-muted"
              style={{ left: 890, top: 218 }}
            >
              時計回り →
            </span>

            {/* 場のドロップゾーン（ドラッグ中のみ強調） */}
            {drag
              ? (() => {
                  const dragging = hand.find((h) => h.card.id === drag.id);
                  const active = isOverDropZone(
                    drag.lift,
                    Boolean(dragging?.playable && result.canAct),
                  );
                  return (
                    <div
                      className="pointer-events-none absolute z-30 rounded-table border-2 border-dashed"
                      style={{
                        left: 202,
                        top: 126,
                        width: 844,
                        height: 342,
                        borderRadius: 171,
                        borderColor: active
                          ? "var(--color-table-accent)"
                          : "var(--color-table-border)",
                        background: active ? "rgba(211,248,128,0.06)" : "transparent",
                      }}
                      data-testid="drop-zone"
                    />
                  );
                })()
              : null}

            {/* 山札 */}
            {!deckEmpty ? (
              <div
                className={`absolute z-20${dealing ? " anim-shuffle" : ""}${
                  deckPress ? " anim-deck-press" : ""
                }`}
                style={{ left: 493, top: 224 }}
                data-testid="deck-stack"
                data-deck-press={deckPress ? "true" : undefined}
              >
                <div className="relative h-[120px] w-[84px]">
                  {[8, 4, 0].map((offset, i) => (
                    <div
                      key={offset}
                      ref={offset === 0 ? deckTopRef : undefined}
                      data-testid={offset === 0 ? "deck-top" : undefined}
                      className="absolute flex items-center justify-center"
                      style={{
                        left: offset,
                        top: offset * -1,
                        width: 84,
                        height: 120,
                        background: "var(--color-card-back)",
                        border: "1px solid var(--color-card-back-line)",
                        borderRadius: 8,
                        zIndex: i,
                      }}
                    >
                      <div
                        className="flex items-center justify-center"
                        style={{
                          width: 74,
                          height: 110,
                          border: "1px solid var(--color-card-back-inset)",
                          borderRadius: 5,
                        }}
                      >
                        <span className="text-[23px] font-bold text-table-accent">T</span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <div
                className="absolute z-20 flex items-center justify-center rounded-card border border-dashed border-table-border text-[11px] text-table-ink-muted"
                style={{ left: 493, top: 254, width: 84, height: 60 }}
                data-testid="deck-empty"
              >
                山札なし
              </div>
            )}

            {/* 引くボタン 124×34 */}
            <Form
              method="post"
              className="absolute z-20"
              style={{ left: 481, top: 359 }}
              onSubmit={() => {
                if (canDrawNow) startDrawFlight();
              }}
            >
              <input type="hidden" name="intent" value="draw" />
              <button
                type="submit"
                disabled={!canDrawNow}
                data-testid="draw-button"
                className={[
                  "h-[34px] w-[124px] rounded-card-out border text-[13px] font-bold",
                  canDrawNow
                    ? "text-table-accent"
                    : "cursor-not-allowed border-table-border bg-table-sunken text-table-ink-muted",
                ].join(" ")}
                style={
                  canDrawNow
                    ? {
                        background: "var(--color-table-draw)",
                        borderColor: "var(--color-table-draw-line)",
                      }
                    : undefined
                }
              >
                {game ? drawLabel : "開始"}
              </button>
            </Form>

            <div
              className="absolute z-20 text-center text-[11px] font-medium text-table-ink-muted"
              style={{ left: 401, top: 400, width: 284 }}
            >
              山札 {deckCountView}
              {drawReason ? (
                <div className="mt-1" data-testid="draw-reason">
                  {drawReason}
                </div>
              ) : null}
            </div>

            {/* 捨て札 92×132 */}
            <div
              className="absolute z-20"
              style={{ left: 661, top: 216 }}
              data-testid="discard-pile"
            >
              {discardTopView ? (
                <PlayingCard
                  className={discardAnim ? "anim-discard-enter" : undefined}
                  card={discardTopView}
                  size="discard"
                  abilityTitle={
                    discardTopView.abilityName
                      ? (abilitiesByName.get(discardTopView.abilityName)?.title ?? null)
                      : null
                  }
                  description={abilityDescription(discardTopView.abilityName)}
                  testId="discard-top"
                />
              ) : (
                <div
                  className="flex items-center justify-center rounded-card-out border border-dashed border-table-border text-[11px] text-table-ink-muted"
                  style={{ width: 92, height: 132 }}
                >
                  場なし
                </div>
              )}
            </div>

            <div
              className="absolute z-20 text-center text-[12px] font-medium text-table-ink"
              style={{ left: 636, top: 365, width: 142 }}
            >
              {discardTopView
                ? `${discardTopView.color} ${discardTopView.number}`
                : "場のカード（なし）"}
            </div>

            <div
              className="absolute z-20 flex items-center justify-center rounded-pill-sm text-[11px] font-medium"
              style={{
                left: 656,
                top: 402,
                width: 102,
                height: 26,
                background: "var(--color-table-draw)",
                color: "var(--color-table-accent)",
              }}
            >
              いまの色：{discardTopView?.color ?? "なし"}
            </div>

            {!everLoaded && navigation.state !== "idle" ? <GameTableSkeleton /> : null}

            {/* 勝敗パネル */}
            {result.isOver ? (
              <ResultPanel
                result={result}
                onBackToRoom={() => {
                  window.location.href = href("/rooms/:roomID", { roomID: room.code });
                }}
              />
            ) : null}

            {/* ガイド行（状態メッセージの唯一の場所） */}
            <p
              className="absolute z-20 text-center text-[15px] font-medium text-table-ink"
              style={{ left: 500, top: 476, width: 520 }}
              data-testid="guide"
            >
              {guideMessage}
            </p>
          </div>

          {/* 手札の上に「何を出せるか」を常時出す。対象選択のステップ中は同じ場所に操作を出す。 */}
          <div
            className="mt-1 flex h-[22px] items-center"
            style={{ paddingLeft: 258 }}
            data-testid="hint-row"
          >
            {/* 手札の上に「何を出せるか」を常時出す。対象選択のステップ中は同じ場所に操作を出す。 */}
            {stepLabel && result.canAct ? (
              <div className="flex items-center gap-2" data-testid="target-step">
                <span className="inline-flex h-[22px] w-[96px] items-center justify-center rounded-btn border border-table-accent text-[10px] font-bold text-table-accent">
                  {stepLabel}
                </span>
                <span className="text-[11px] text-table-ink-muted">
                  {needsPlayer ? "渡す相手を選ぶ" : "対象のカードを選ぶ"}
                </span>
                {targetPlayerId ? (
                  <button
                    type="button"
                    onClick={() => {
                      setTargetPlayerId(null);
                      setTargetCardId(null);
                    }}
                    className="h-[22px] rounded-btn border border-table-border px-2 text-[11px] text-table-ink hover:bg-table-pill"
                  >
                    ← 相手を選び直す
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={() => {
                    setSelectedCardId(null);
                    setTargetPlayerId(null);
                    setTargetCardId(null);
                  }}
                  className="h-[22px] rounded-btn border border-table-border px-2 text-[11px] text-table-ink-muted hover:bg-table-pill"
                >
                  キャンセル
                </button>
              </div>
            ) : (
              <div className="flex items-center gap-2" data-testid="playable-hint">
                <span className="inline-flex h-[20px] items-center rounded-chip bg-table-pill px-2 text-[10px] font-bold text-table-accent">
                  出せるカード
                </span>
                <span className="text-[13px] font-medium text-table-ink">
                  {playableHint(discardTopView)}
                </span>
                <span className="text-[11px] text-table-ink-muted">
                  （手札の出せる札 {playableCount}枚）
                </span>
              </div>
            )}
          </div>

          {/* 手札パネル 1344×224 */}
          <div
            ref={handPanelRef}
            className="relative mt-1 h-[224px] w-full rounded-hand border border-table-border bg-table-panel"
            data-testid="hand-panel"
            data-dealing={dealing ? "true" : undefined}
            style={dealing ? { pointerEvents: "none", opacity: 1 } : undefined}
          >
            <p
              className="absolute text-[10px] font-bold tracking-[0.12em] text-table-ink-muted"
              style={{ left: 28, top: 22 }}
            >
              YOUR HAND
            </p>
            <p
              className="absolute text-[17px] font-bold text-table-ink"
              style={{ left: 28, top: 46 }}
            >
              {me.displayName}
            </p>
            <p className="absolute text-[13px] text-table-ink-muted" style={{ left: 28, top: 80 }}>
              手札 {dealtHand.length}枚
            </p>

            {/* 出そうとしているカード */}
            {selected ? (
              <div className="absolute z-10" style={{ left: 27, top: 132 }}>
                <PlayingCard
                  card={selected.card}
                  size="preview"
                  abilityTitle={selected.abilityTitle}
                />
                <p className="mt-1 w-[62px] text-center text-[9px] leading-tight text-table-ink-muted">
                  出そうとしているカード
                </p>
              </div>
            ) : null}

            {/* 手札カード x=306+86n（選択中は持ち上げ） */}
            <div
              className="absolute inset-0"
              onKeyDown={(event) => {
                if (!result.canAct || needsCard) return;
                const index = handView.findIndex((h) => h.card.id === selectedCardId);
                if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
                  const delta = event.key === "ArrowRight" ? 1 : -1;
                  const next = Math.min(
                    handView.length - 1,
                    Math.max(0, index < 0 ? 0 : index + delta),
                  );
                  const card = handView[next];
                  if (card) setSelectedCardId(card.card.id);
                  event.preventDefault();
                }
                if (event.key === "Enter" && selected) {
                  playCard(selected);
                  event.preventDefault();
                }
              }}
            >
              {dealtHand.map((h, i) => {
                const isDragging = drag?.id === h.card.id;
                const lifted = selectedCardId === h.card.id;
                const expanding = expandIds.includes(h.card.id);
                return (
                  <div
                    key={h.card.id}
                    data-hand-slot={i}
                    data-held={heldIds.includes(h.card.id) ? "true" : undefined}
                    className={[
                      "absolute touch-none select-none rounded-card-out",
                      expanding ? "anim-slot-expand" : "",
                      !expanding && enteringIds.includes(h.card.id) ? "anim-card-enter" : "",
                      flippingIds.includes(h.card.id) ? "anim-flip anim-glow" : "",
                      revealingIds.includes(h.card.id) ? "anim-deal-flip" : "",
                      dealing ? "anim-deal" : "",
                      h.playable && result.canAct && !dealing
                        ? "ring-2 ring-table-accent brightness-105"
                        : "",
                      dealing ? "ring-1 ring-table-border" : "",
                    ]
                      .filter(Boolean)
                      .join(" ")}
                    style={{
                      left: 306 + i * 86,
                      top: lifted ? 34 : 46,
                      visibility: heldIds.includes(h.card.id) ? "hidden" : undefined,
                      transform: isDragging ? `translateY(${-drag.lift}px) scale(1.05)` : undefined,
                      zIndex: isDragging ? 60 : undefined,
                      transition: isDragging ? "none" : "transform 200ms cubic-bezier(.2,.8,.2,1)",
                      filter: isDragging ? "drop-shadow(0 12px 18px rgba(0,0,0,0.55))" : undefined,
                      cursor: h.playable && result.canAct ? "grab" : "not-allowed",
                    }}
                    data-dragging={isDragging ? "true" : undefined}
                    onPointerDown={(event) => {
                      if (!result.canAct) return;
                      if (!h.playable) return;
                      // マウスは左ボタンだけで掴む。
                      if (event.pointerType === "mouse" && event.button !== 0) return;
                      // ブラウザ既定のドラッグ（画像のネイティブ DnD・テキスト選択）を止める。
                      // 止めないと最初の pointermove で dragstart → pointercancel が飛び、
                      // ここで掴んだ状態が即座に解除されてしまう。
                      event.preventDefault();
                      // キャプチャはカードの BUTTON に取る。ラッパー（親）に取ると
                      // click / dblclick のターゲットがラッパーへ付け替わり、
                      // カード内の onClick / onDoubleClick が発火しなくなる。
                      const cardEl = (
                        event.target instanceof Element ? event.target.closest("button") : null
                      ) as HTMLButtonElement | null;
                      try {
                        (cardEl ?? event.currentTarget).setPointerCapture(event.pointerId);
                      } catch {
                        // 一部の環境ではキャプチャできないが、ドラッグ自体は継続できる
                      }
                      // preventDefault すると既定の mousedown が止まりフォーカスも移らない。
                      // ←/→ と Enter のキー操作は焦点がカードにあることが前提なので明示的に移す。
                      cardEl?.focus({ preventScroll: true });
                      dragStartRef.current = { id: h.card.id, startY: event.clientY };
                      suppressClickRef.current = false;
                      setDrag(null);
                    }}
                    onPointerMove={(event) => {
                      const start = dragStartRef.current;
                      if (!start || start.id !== h.card.id) return;
                      const lift = Math.max(0, start.startY - event.clientY);
                      if (!isDragStarted(lift)) return;
                      setDrag({ id: h.card.id, lift });
                    }}
                    onPointerUp={(event) => {
                      const start = dragStartRef.current;
                      if (!start || start.id !== h.card.id) return;
                      dragStartRef.current = null;
                      const lift = Math.max(0, start.startY - event.clientY);
                      setDrag(null);
                      // 動いていなければクリック。選択はカードの onClick に任せる
                      // （ここでも選択すると click のトグルと二重になる）。
                      if (!isDragStarted(lift)) return;
                      suppressClickRef.current = true;
                      const decision = dropTargetFor(lift, h.playable);
                      if (decision === "play") {
                        playCard(h);
                      } else {
                        setSelectedCardId(h.card.id);
                      }
                    }}
                    onPointerCancel={() => {
                      dragStartRef.current = null;
                      setDrag(null);
                    }}
                  >
                    <PlayingCard
                      card={h.card}
                      abilityTitle={h.abilityTitle}
                      description={
                        h.playable ? abilityDescription(h.card.abilityName) : (h.reason ?? null)
                      }
                      selected={lifted || targetCardId === h.card.id}
                      disabled={
                        !result.canAct || (needsCard ? h.card.id === selectedCardId : !h.playable)
                      }
                      onClick={() => {
                        if (suppressClickRef.current) {
                          suppressClickRef.current = false;
                          return;
                        }
                        if (!result.canAct) return;
                        if (needsCard) {
                          if (h.card.id === selectedCardId) return;
                          setTargetCardId((cur) => (cur === h.card.id ? null : h.card.id));
                          return;
                        }
                        if (!h.playable) return;
                        setSelectedCardId((cur) => (cur === h.card.id ? null : h.card.id));
                        setTargetPlayerId(null);
                        setTargetCardId(null);
                      }}
                      onDoubleClick={
                        needsCard
                          ? undefined
                          : () => {
                              playCard(h);
                            }
                      }
                      testId="hand-card"
                    />
                  </div>
                );
              })}
            </div>

            {/* 主CTA 238×56（2段操作: 選ぶ → 出す）。選択中は手札の近く（選んだカードの真下）へ移す。 */}
            <Form
              method="post"
              className="absolute z-20"
              style={{ left: ctaLeft, top: ctaTop }}
              data-testid="play-form"
              data-cta-position={selectedIndex >= 0 ? "hand" : "panel"}
            >
              <input type="hidden" name="intent" value="play" />
              <input type="hidden" name="cardId" value={selectedCardId ?? ""} />
              <input type="hidden" name="targetCardId" value={targetCardId ?? ""} />
              <input type="hidden" name="targetPlayerId" value={targetPlayerId ?? ""} />
              <button
                type="submit"
                disabled={!readyToPlay}
                data-testid="play-button"
                className={[
                  ctaHeightClass,
                  "w-[238px] rounded-cta bg-table-accent text-[15px] font-bold text-table-accent-ink hover:brightness-105 disabled:cursor-not-allowed disabled:bg-table-sunken disabled:text-table-ink-muted",
                ].join(" ")}
              >
                {selected
                  ? needsPlayer
                    ? "相手を選んでください"
                    : needsCard && !targetCardId
                      ? "対象を選んでください"
                      : "カードを出す"
                  : "カードを選ぶ"}
              </button>
            </Form>

            <Form method="post" className="absolute z-20" style={{ left: 1078, top: 124 }}>
              <input type="hidden" name="intent" value="pass" />
              <button
                type="submit"
                disabled={!result.canAct}
                className="h-[34px] w-[238px] rounded-card-out border border-table-border text-[12px] font-medium text-table-ink hover:bg-table-pill disabled:cursor-not-allowed disabled:text-table-ink-muted"
              >
                パス
              </button>
            </Form>

            <p
              className="absolute text-[11px] leading-relaxed text-table-ink-muted"
              style={{ left: 1080, top: 170, width: 238 }}
            >
              {selected
                ? needsPlayer
                  ? `${selected.abilityTitle ?? "効果"} — 渡す相手を選んでください（Esc で戻る）`
                  : needsCard
                    ? targetCardId
                      ? `${selected.abilityTitle ?? "効果"} — 選んだカードを確定できます`
                      : `${selected.abilityTitle ?? "効果"} — 対象のカードを選んでください`
                    : `${selected.abilityTitle ?? "効果なし"} — ${
                        selected.reason ?? selected.targetHint ?? "そのまま出せます"
                      }`
                : "カードを選ぶと、ここに出せるかどうかが出ます。"}
            </p>
          </div>
        </main>

        {actionError ? (
          <div
            className="absolute left-1/2 top-[96px] z-40 flex -translate-x-1/2 items-center gap-3 rounded-btn border border-table-border bg-table-panel px-4 py-2"
            role="alert"
            data-testid="game-error"
          >
            <span className="inline-flex items-center rounded-badge bg-table-pill px-2.5 py-1 text-[10px] font-bold tracking-[0.08em] text-table-accent">
              ERROR 400
            </span>
            <p className="text-[13px] text-table-ink">{actionError}</p>
          </div>
        ) : null}

        {showRules ? (
          <div className="absolute inset-0 z-50 flex items-center justify-center bg-table-bg/80 p-12">
            <div className="max-h-full w-[960px] overflow-y-auto rounded-panel border border-table-border bg-table-panel p-6 text-[13px] leading-relaxed text-table-ink">
              <p className="font-bold text-table-accent">ルール（要点）</p>
              <ul className="mt-2 list-disc space-y-1 pl-5 text-table-ink-muted">
                <li>場の色か数字が同じカードを出せます。場が空なら何でも出せます。</li>
                <li>任意ドローは1ターンに1回。効果による強制ドローは制限外です。</li>
                <li>山札が尽きたら捨て札を切り直します。両方空でも対戦は続きます。</li>
                <li>手札が0枚になった人の勝ち。同時上がりとデッドロックは引き分けです。</li>
              </ul>

              <p className="mt-6 text-[13px] font-bold text-table-accent">カードの効果（22種）</p>
              <p className="mt-1 text-[11px] text-table-ink-muted">
                カードの上にカーソルを置くか、Tab でフォーカスすると説明が出ます。
              </p>
              <div className="mt-3 space-y-4" data-testid="ability-list">
                {ABILITY_GROUPS.map((group) => (
                  <section key={group.title}>
                    <div className="flex items-center gap-2 border-b border-table-border pb-1">
                      <h4 className="text-[10px] font-bold tracking-[0.08em] text-table-accent">
                        {group.title}
                      </h4>
                      <span className="inline-flex h-[16px] min-w-[16px] items-center justify-center rounded-chip bg-table-pill px-1 text-[10px] font-bold text-table-ink-muted">
                        {group.names.length}
                      </span>
                    </div>
                    <ul className="mt-1 grid grid-cols-2 gap-x-6">
                      {group.names.map((name) => {
                        const text = abilityTextOf(name);
                        if (!text) return null;
                        return (
                          <li
                            key={name}
                            className="flex h-[26px] items-center gap-2 whitespace-nowrap text-[12px]"
                          >
                            <span className="w-[96px] shrink-0 font-bold text-table-ink">
                              {text.title}
                            </span>
                            <span className="text-table-ink-muted">{text.description}</span>
                          </li>
                        );
                      })}
                    </ul>
                  </section>
                ))}
              </div>
              <ul
                className="mt-4 space-y-1 text-[11px] text-table-ink-muted"
                data-testid="ability-notes"
              >
                {ABILITY_NOTES.map((note) => (
                  <li key={`note-${note.name}`}>※{note.note}</li>
                ))}
              </ul>
              <button
                type="button"
                onClick={() => setShowRules(false)}
                className="mt-4 h-9 rounded-btn border border-table-border px-3 text-[13px] text-table-ink"
              >
                閉じる
              </button>
            </div>
          </div>
        ) : null}

        {!game ? (
          <div className="absolute bottom-[26px] left-1/2 z-40 -translate-x-1/2">
            <Form method="post">
              <input type="hidden" name="intent" value="start" />
              <button
                type="submit"
                className="h-[56px] w-[238px] rounded-cta bg-table-accent text-[15px] font-bold text-table-accent-ink"
              >
                対戦を開始
              </button>
            </Form>
          </div>
        ) : null}
      </div>

      {/* 引く: 山札の一番上から手札の末尾スロットへ飛ぶカード（fixed なのでステージの拡縮に影響されない） */}
      {flight ? (
        <div
          key={flight.key}
          ref={flightElRef}
          className="pointer-events-none fixed z-[70]"
          data-testid="draw-flight"
          style={{
            left: flight.from.x,
            top: flight.from.y,
            width: flight.from.width,
            height: flight.from.height,
          }}
        >
          <div
            className="flex h-full w-full items-center justify-center"
            style={{
              background: "var(--color-card-back)",
              border: "1px solid var(--color-card-back-line)",
              borderRadius: 8,
            }}
          >
            <div
              className="flex items-center justify-center"
              style={{
                width: "88%",
                height: "92%",
                border: "1px solid var(--color-card-back-inset)",
                borderRadius: 5,
              }}
            >
              <span className="text-[23px] font-bold text-table-accent">T</span>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
