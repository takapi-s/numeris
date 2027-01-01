import { db } from "@packages/db/client.server";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Form, data, href, redirect, useNavigation, useRevalidator, useSubmit } from "react-router";
import { useAudioEngine } from "../../audio/AudioProvider";
import type { AudioCue, AudioCueID, GameAudioSnapshot } from "../../audio/audioCue";
import {
  AUDIO_DEFAULTS,
  type AudioSettings,
  loadAudioSettings,
  saveAudioSettings,
} from "../../audio/audioSettings";
import { BgmToggle } from "../../components/audio/BgmToggle";
import { CardFlight, type FlightSpec } from "../../components/game/CardFlight";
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
  HAND_SLOT,
  handGroupLeft,
  PASS_NOTICE,
  type Rect,
  dealTotalMs,
  drawDuration,
  handSlotStageRect,
  motionPreference,
  playDuration,
  prefersReducedMotion,
} from "../../game/domain/animation";
import { dropTargetFor, isDragStarted, isOverDropZone } from "../../game/domain/dragPlay";
import {
  type HandDrawFlight,
  detectHandIncreases,
  planHandDrawFlights,
  planOpponentDrawFlights,
} from "../../game/domain/drawFlights";
import { describeGameResult } from "../../game/domain/gameResult";
import { describeGameTable } from "../../game/domain/gameTableView";
import { cardFaceLabel, colorLabel, describeHand, handHintLine } from "../../game/domain/handView";
import {
  NO_PENDING_SELECTION,
  escapeSelection,
  releaseStaleSelection,
} from "../../game/domain/selection";
import { useGameAudio } from "../../hooks/useGameAudio";
import { supabaseBrowser } from "../../lib/supabase.client";
import { leaveRoomPhase } from "../../lib/uiEventPayloads";
import { uiLogger } from "../../lib/uiLog";
import type { Route } from "./+types/route";

declare global {
  interface Window {
    /** 開発時だけ: 鳴らした cue の記録（実機確認用）。 */
    __audioLog?: Array<{ id: AudioCueID; at: number }>;
  }
}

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
  /** `wins` は通算勝利数（勝敗画面の「あなたの通算 勝利 N」に出す）。 */
  me: { playerId: string; displayName: string; wins: number };
  abilities: AbilityDefinition[];
};

/** DOMRect → プレーンな矩形（fixed のオーバーレイへ渡す）。 */
function rectOf(el: Element): Rect {
  const r = el.getBoundingClientRect();
  return { x: r.left, y: r.top, width: r.width, height: r.height };
}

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
    me: { playerId: me.playerId, displayName: me.displayName, wins: me.wins },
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
  const actionId = optionalFormValue(form.get("actionId")) ?? undefined;

  const gameService = new GameService(dbClient);

  // 退出: 対戦中の離脱は状態（不戦勝・手番送り）とイベントに残してからロビーへ戻す。
  // 確認ダイアログは画面側で出す（待機室の退出は確認なし）。
  // action_id は game_events（player_left / game_finished）に載せ、ui_events と突合できるようにする。
  if (intent === "leave_room") {
    await gameService.leaveGame(roomPublicId, me.playerId, actionId);
    throw redirect("/");
  }

  try {
    const isE2E = args.request.headers.get("x-e2e") === "1";
    if (intent === "draw") {
      await gameService.applyIntent(roomPublicId, me.playerId, {
        type: "draw",
        actionId,
        e2e: isE2E,
      });
      return null;
    }
    if (intent === "pass") {
      await gameService.applyIntent(roomPublicId, me.playerId, {
        type: "pass",
        actionId,
        e2e: isE2E,
      });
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
        actionId,
        e2e: isE2E,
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
  // カード選択→対象選択→プレイ を同じ action_id で相関させる。
  const actionIdRef = useRef<string | null>(null);
  const currentActionId = () => {
    if (!actionIdRef.current) actionIdRef.current = uiLogger().newActionId();
    return actionIdRef.current;
  };
  const logUi = (
    controlId: string,
    payload: Record<string, unknown> = {},
    gameId: number | null = game?.id ?? null,
  ) => {
    uiLogger().log({
      screen: "game",
      controlId,
      actionId: currentActionId(),
      roomId: room.id,
      gameId,
      payload,
    });
  };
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
  // 飛翔（引く・配布・出札）はすべて flights に積み、CardFlight が1枚ずつ描く。
  const [flights, setFlights] = useState<FlightSpec[]>([]);
  const flightSeq = useRef(0);
  // 同時に走っている飛翔の枚数（上限判定用。state を依存に入れると差分検出が再実行される）。
  const inFlightRef = useRef(0);
  // 手動ドローで積んだ飛翔の枚数と時刻（状態が届くまで二重に積まない）。
  const manualDrawRef = useRef<{ count: number; at: number }>({ count: 0, at: 0 });
  // 能力ドローの発車待ちタイマー（アンマウント時に畳む）。
  const drawTimersRef = useRef<number[]>([]);
  // 引く: 山札→手札の飛翔と着地。
  const [deckPress, setDeckPress] = useState(false);
  const [deckPressTick, setDeckPressTick] = useState(0);
  const [deckOverride, setDeckOverride] = useState<number | null>(null);
  const [heldIds, setHeldIds] = useState<string[]>([]);
  const [expandIds, setExpandIds] = useState<string[]>([]);
  const deckTopRef = useRef<HTMLDivElement | null>(null);
  const handPanelRef = useRef<HTMLDivElement | null>(null);
  const flightRef = useRef<{ done: boolean } | null>(null);
  const heldRef = useRef<string[]>([]);
  const landingRef = useRef(false);
  // 出札の飛翔起点（手札カード・相手席）と終点（捨て札）の実測用。
  const handCardRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const seatRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const discardPileRef = useRef<HTMLDivElement | null>(null);
  const prevOppCounts = useRef<Record<string, number>>({});
  // 直前に表示していた捨て札 top（相手の出札の飛翔元を決めるのに使う）。
  const prevDiscardCard = useRef<GameCard | null>(null);
  // 着地するまで捨て札を前の top のまま見せる（飛翔中に新しい top を出さない）。
  const [discardHold, setDiscardHold] = useState<{
    card: GameCard;
    prevTop: GameCard | null;
  } | null>(null);
  // 自分の出札: どのカードが飛んでいるか／着地したか。
  const playFlightRef = useRef<{ cardId: string; landed: boolean } | null>(null);
  // 着地待ちの捨て札（飛翔が何らかの理由で畳まれなかったときの保険にも使う）。
  const discardHoldRef = useRef<{ card: GameCard; prevTop: GameCard | null } | null>(null);
  // 配布の飛翔先（相手席）を effect の依存にせず読むための鏡。
  const opponentsRef = useRef<Array<{ playerId: string }>>([]);
  // 掴んだ位置は再描画に使わないので ref に持つ（state にすると pointermove ごとに stale になる）。
  const dragStartRef = useRef<{ id: string; startY: number } | null>(null);
  // ドラッグとして処理した直後の click を 1 回だけ捨てる（選択のトグルと二重に走らせない）。
  const suppressClickRef = useRef(false);
  const [optimistic, setOptimistic] = useState<{ removedId: string; top: GameCard } | null>(null);
  const [everLoaded, setEverLoaded] = useState(Boolean(game));
  // 対戦中の退出は確認ダイアログを挟む（待機室の退出は確認なし）。
  const [confirmLeave, setConfirmLeave] = useState(false);
  // 「〈名前〉が退出しました」は状態の差分で出し、6秒で自動的に消す。
  const [leaveNotice, setLeaveNotice] = useState<{ playerId: string; displayName: string } | null>(
    null,
  );
  // パスの通知。自分は「パスしました」を2秒、他の人は「〈名前〉さんがパスしました」を5秒。
  const [passNotice, setPassNotice] = useState<
    { mine: true } | { mine: false; displayName: string } | null
  >(null);
  // 手番が変わったときだけ、手番バナーを1回だけ強調する。
  const [turnFlash, setTurnFlash] = useState(false);
  const prevTurnPlayerRef = useRef<string | null>(null);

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

  // 音: 設定は localStorage に持つ。BGM は既定オフ（0）。
  const [audioSettings, setAudioSettings] = useState<AudioSettings>(AUDIO_DEFAULTS);
  // localStorage はクライアントでしか読めないので、マウント後に読み直す（SSR と食い違わせない）。
  useEffect(() => {
    setAudioSettings(loadAudioSettings());
  }, []);
  const handleAudioSettingsChange = useCallback((next: AudioSettings) => {
    setAudioSettings(next);
    saveAudioSettings(next);
  }, []);

  // ability を鳴らす判定は「自分の手札の abilityName が変わったか」で行う。
  // 1 つ前の手札を ref に持ち、state の差分から lastEvent を決める。
  const prevMineForAudio = useRef<GameCard[] | null>(null);
  const audioSnapshot = useMemo<GameAudioSnapshot | null>(() => {
    if (!state) return null;
    const mine = state.hands?.[me.playerId] ?? [];
    const before = prevMineForAudio.current;
    // 同じ配列を 2 回評価したとき（再計算）は「変化なし」にする。
    const abilityChanged =
      before !== null &&
      before !== mine &&
      mine.some((card) => {
        const prevCard = before.find((c) => c.id === card.id);
        return (
          prevCard !== undefined && (prevCard.abilityName ?? null) !== (card.abilityName ?? null)
        );
      });
    prevMineForAudio.current = mine;
    return {
      selfPlayerId: me.playerId,
      handCount: mine.length,
      deckCount: state.deck.length,
      discardPileId: state.discardPile?.[0]?.id ?? null,
      turnPlayerId: state.currentTurnPlayerId ?? null,
      isSelfTurn: state.currentTurnPlayerId === me.playerId,
      winnerPlayerId: state.winnerPlayerId ?? null,
      turnNumber: state.turnNumber,
      lastEvent: before === null ? "none" : abilityChanged ? "ability" : "play",
    };
  }, [state, me.playerId]);

  // 直近に鳴らした cue。DOM の data-audio-cue と（開発時のみ）window.__audioLog に出す。
  const [lastAudioCue, setLastAudioCue] = useState<AudioCueID | null>(null);
  const handleAudioCue = useCallback((cues: AudioCue[]) => {
    const last = cues[cues.length - 1];
    if (!last) return;
    setLastAudioCue(last.id);
    if (import.meta.env.DEV && typeof window !== "undefined") {
      const at = Date.now();
      const entries = cues.map((cue) => ({ id: cue.id, at }));
      window.__audioLog = [...(window.__audioLog ?? []), ...entries];
    }
  }, []);
  // BGM は Provider（root）が持つ。ゲーム画面は効果音だけを鳴らす。
  const audioEngine = useAudioEngine();
  useGameAudio({
    snapshot: audioSnapshot,
    settings: audioSettings,
    onSettingsChange: handleAudioSettingsChange,
    port: audioEngine,
    onCue: handleAudioCue,
  });

  const handView = optimistic ? hand.filter((h) => h.card.id !== optimistic.removedId) : hand;
  // 配布中は「着地した枚数」だけ描く（飛んでいる間はスロットに置かない）。
  const dealtHand = dealing ? handView.slice(0, dealCount) : handView;
  const dealTotal = game ? (game.state.hands?.[me.playerId]?.length ?? 0) : 0;
  // 引いた瞬間に山札の残数を減らす（楽観的）。配布中も1枚ずつ減らして見せる。
  const deckCountView = dealing
    ? table.deckCount + Math.max(0, dealTotal - dealCount)
    : (deckOverride ?? table.deckCount);
  // 飛翔中は前の top のまま。着地してから新しい top を確定する。
  const discardTopView = discardHold
    ? discardHold.prevTop
    : optimistic
      ? optimistic.top
      : table.discardTop;
  discardHoldRef.current = discardHold;
  const selected = hand.find((h) => h.card.id === selectedCardId) ?? null;
  const selectedIndex = selected ? handView.findIndex((h) => h.card.id === selected.card.id) : -1;
  const playableCount = handView.filter((h) => h.playable).length;
  // 「出す」は選択中だけ手札の近く（選んだカードの真下）へ移す。未選択は従来の右側。
  const ctaLeft =
    selectedIndex >= 0
      ? Math.min(
          1094,
          Math.max(12, handGroupLeft(handView.length) + selectedIndex * HAND_SLOT.pitch + 51 - 119),
        )
      : 1078;
  const ctaTop = selectedIndex >= 0 ? 228 : 58;
  const ctaHeightClass = selectedIndex >= 0 ? "h-[48px]" : "h-[56px]";

  /** カードを出す（ドラッグのドロップ・ダブルクリック・Enter）。対象選択が必要なら2段目へ。 */
  const playCard = (card: (typeof hand)[number]) => {
    if (!card.playable || !result.canAct) return;
    if (card.requirement) {
      actionIdRef.current = uiLogger().newActionId();
      logUi("select-card", { cardId: card.card.id, requirement: card.requirement });
      setSelectedCardId(card.card.id);
      setTargetPlayerId(null);
      setTargetCardId(null);
      return;
    }
    setOptimistic({ removedId: card.card.id, top: card.card });
    // 手札カードの矩形 → 捨て札へ飛ばす（状態更新の前に起点を測る）。
    startPlayFlight(card.card, card.card.id);
    submit(
      {
        intent: "play",
        cardId: card.card.id,
        targetCardId: "",
        targetPlayerId: "",
        actionId: currentActionId(),
      },
      {
        method: "post",
      },
    );
  };
  /** 対象選択の待ち状態を捨てる（パス・引く・キャンセルで使う）。 */
  const cancelPendingSelection = () => {
    if (selectedCardId || targetPlayerId || targetCardId) logUi("cancel-selection");
    setSelectedCardId(null);
    setTargetPlayerId(null);
    setTargetCardId(null);
  };
  /** 退出の操作ログ。対戦中か待機中かを残し、game_events と突合する action_id を用意する。 */
  const startLeave = () => {
    actionIdRef.current = uiLogger().newActionId();
    logUi("leave-room", { phase: leaveRoomPhase(game?.state.status ?? null) });
    return currentActionId();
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
  opponentsRef.current = opponents;
  const playerCount = state?.players?.length ?? 1;

  // Realtime: イベントが増えたら loader を取り直して盤面を更新する。
  const refresh = useCallback(() => {
    if (revalidator.state === "idle") revalidator.revalidate();
  }, [revalidator]);

  /** 飛翔を1枚積む（引く・配布・出札で共用）。着地したら自分で消える。 */
  const addFlight = useCallback(
    (spec: Omit<FlightSpec, "key" | "onDone"> & { onDone: () => void }) => {
      flightSeq.current += 1;
      const key = flightSeq.current;
      inFlightRef.current += 1;
      setFlights((cur) => [
        ...cur,
        {
          ...spec,
          key,
          onDone: () => {
            inFlightRef.current = Math.max(0, inFlightRef.current - 1);
            setFlights((rest) => rest.filter((f) => f.key !== key));
            spec.onDone();
          },
        },
      ]);
    },
    [],
  );

  /** 捨て札の入れ替えを短く見せる（着地後に呼ぶ）。 */
  const flashDiscard = useCallback(() => {
    setDiscardAnim(true);
    window.setTimeout(() => setDiscardAnim(false), ANIM.discardSwap + 80);
  }, []);

  /** 着地: 隠していた札を出し、幅0から開く。 */
  const landDraw = useCallback((ids: string[]) => {
    flightRef.current = null;
    heldRef.current = [];
    setHeldIds([]);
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
    const panel = panelEl.getBoundingClientRect();
    // 手札パネルは 1440×900 のステージ座標で 1344 幅。実寸との比でスロット座標を出す。
    const scale = panel.width > 0 ? panel.width / 1344 : 1;
    // カードの left/top は“枠の内側”基準なので、1px の border ぶんを足す。
    const originX = panel.left + panelEl.clientLeft * scale;
    const originY = panel.top + panelEl.clientTop * scale;
    const slot = handSlotStageRect(handView.length, handView.length + 1);
    setDeckPress(true);
    window.setTimeout(() => setDeckPress(false), ANIM.deckPress);
    setDeckOverride(Math.max(0, table.deckCount - 1));
    // 手動ドローは押した時点で飛翔を積む。状態が届いたときに能力ドローの差分として
    // 二重に積まないよう、ここで枚数を記録しておく（2秒で失効）。
    manualDrawRef.current = { count: manualDrawRef.current.count + 1, at: Date.now() };
    if (prefersReducedMotion()) {
      // reduced-motion: 飛ばさず、状態が届いた時点でそのまま置く（飛翔0件）。
      flightRef.current = null;
      landingRef.current = false;
      return;
    }
    flightRef.current = { done: false };
    landingRef.current = false;
    addFlight({
      kind: "draw",
      from: rectOf(deckEl),
      to: {
        x: originX + slot.x * scale,
        y: originY + slot.y * scale,
        width: slot.width * scale,
        height: slot.height * scale,
      },
      duration: drawDuration(motionPreference(prefersReducedMotion())),
      rotate: ANIM.drawRotate,
      arc: ANIM.drawArc,
      face: null,
      flipAtLand: false,
      onDone: () => {
        // 着地は「カードが届いた」か「飛び終わった」の遅い方に合わせる。
        if (flightRef.current) flightRef.current.done = true;
        landingRef.current = true;
        window.setTimeout(() => {
          landingRef.current = false;
        }, 600);
        if (heldRef.current.length > 0) landDraw(heldRef.current);
      },
    });
  }, [dealing, handView.length, table.deckCount, addFlight, landDraw]);

  /**
   * 能力起点のドロー（噴火・サイクロン・光よ!!・引き直し等）: 山札 → 増えたスロットへ飛ばす。
   * サーバーは手札を増やすだけなので、状態の差分でここから飛翔を積む。
   * 70ms ずつずらして発車し、着地した1枚だけを手札に出す（飛んでいる間は hidden）。
   */
  const queueAbilityDrawFlights = useCallback(
    (plan: HandDrawFlight[]) => {
      const deckEl = deckTopRef.current;
      const panelEl = handPanelRef.current;
      if (!deckEl || !panelEl) {
        // 山札が空（deck-empty）などで矩形が取れない → 飛ばさずにその場で出す。
        const ids = plan.map((f) => f.id);
        heldRef.current = heldRef.current.filter((id) => !ids.includes(id));
        setHeldIds(heldRef.current);
        return;
      }
      const panel = panelEl.getBoundingClientRect();
      const scale = panel.width > 0 ? panel.width / 1344 : 1;
      const originX = panel.left + panelEl.clientLeft * scale;
      const originY = panel.top + panelEl.clientTop * scale;
      const from = rectOf(deckEl);
      if (!flightRef.current || flightRef.current.done) flightRef.current = { done: false };
      for (const item of plan) {
        const timer = window.setTimeout(() => {
          const slot = handSlotStageRect(item.index, handView.length);
          addFlight({
            kind: "draw",
            from,
            to: {
              x: originX + slot.x * scale,
              y: originY + slot.y * scale,
              width: slot.width * scale,
              height: slot.height * scale,
            },
            duration: drawDuration(motionPreference(prefersReducedMotion())),
            rotate: ANIM.drawRotate,
            arc: ANIM.drawArc,
            face: null,
            flipAtLand: false,
            onDone: () => {
              // 着地した1枚だけを手札に出す（複数枚をまとめて出さない）。
              heldRef.current = heldRef.current.filter((id) => id !== item.id);
              setHeldIds(heldRef.current);
              setExpandIds((cur) => (cur.includes(item.id) ? cur : [...cur, item.id]));
              window.setTimeout(
                () => setExpandIds((cur) => cur.filter((id) => id !== item.id)),
                ANIM.slotExpand + 80,
              );
              // 全部着地したら「飛翔中」を解除し、以降の更新を通常の差分処理へ戻す。
              if (heldRef.current.length === 0 && flightRef.current) {
                flightRef.current.done = true;
                landingRef.current = true;
                window.setTimeout(() => {
                  landingRef.current = false;
                }, 600);
              }
            },
          });
        }, item.delay);
        drawTimersRef.current.push(timer);
      }
    },
    [addFlight],
  );

  useEffect(
    () => () => {
      for (const timer of drawTimersRef.current) window.clearTimeout(timer);
      drawTimersRef.current = [];
    },
    [],
  );

  /** 着地待ちの捨て札が残り続けないようにする保険（飛翔が畳まれなかった場合）。 */
  const releaseStuckHold = useCallback(
    (cardId: string) => {
      window.setTimeout(
        () => {
          if (discardHoldRef.current?.card.id === cardId) {
            setDiscardHold(null);
            flashDiscard();
          }
        },
        ANIM.play + ANIM.flipLand + 400,
      );
    },
    [flashDiscard],
  );

  /**
   * 自分の出札: 手札カードの矩形 → 捨て札パイルの矩形へ飛ばす（240ms・弧）。
   * ドラッグ中は掴んでいる（lift 済みの）矩形がそのまま起点になる。
   */
  const startPlayFlight = (card: GameCard, cardId: string) => {
    const el = handCardRefs.current.get(cardId);
    const target = discardPileRef.current;
    if (!el || !target) return;
    // 着地するまで捨て札は前の top のまま見せる。
    setDiscardHold({ card, prevTop: table.discardTop });
    playFlightRef.current = { cardId, landed: false };
    releaseStuckHold(cardId);
    if (prefersReducedMotion()) {
      // reduced-motion: 飛ばさず、その場で新しい top に確定する。
      playFlightRef.current = null;
      setDiscardHold(null);
      flashDiscard();
      return;
    }
    addFlight({
      kind: "play",
      from: rectOf(el),
      to: rectOf(target),
      duration: playDuration(motionPreference(false)),
      rotate: ANIM.playRotate,
      arc: ANIM.playArc,
      face: card,
      flipAtLand: false,
      onDone: () => {
        if (playFlightRef.current) playFlightRef.current.landed = true;
        // 着地した時点で新しい top を見せる（実データは楽観値 → サーバー値で確定）。
        // 状態が届いていれば、この時点で table.discardTop が新しい札になっている。
        setDiscardHold(null);
        flashDiscard();
      },
    });
  };

  /**
   * 相手の出札: 相手席の伏せ札 → 捨て札へ飛ばし、到着で表を向ける（240ms＋200ms）。
   */
  const startOpponentFlight = useCallback(
    (playerId: string, card: GameCard, prevTop: GameCard | null) => {
      const seatEl = seatRefs.current.get(playerId);
      const target = discardPileRef.current;
      if (!seatEl || !target) return;
      const cardsEl = seatEl.querySelector('[data-testid="seat-cards"]') ?? seatEl;
      setDiscardHold({ card, prevTop });
      releaseStuckHold(card.id);
      if (prefersReducedMotion()) {
        setDiscardHold(null);
        flashDiscard();
        return;
      }
      addFlight({
        kind: "opponent",
        from: rectOf(cardsEl),
        to: rectOf(target),
        duration: playDuration(motionPreference(false)),
        rotate: ANIM.playRotate,
        arc: ANIM.playArc,
        face: card,
        flipAtLand: true,
        onDone: () => {
          setDiscardHold(null);
          flashDiscard();
        },
      });
    },
    [addFlight, flashDiscard, releaseStuckHold],
  );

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

    // 能力起点のドローはサーバーが手札を増やすだけなので、増えた id から飛翔を積む。
    // 手動ドローで押下時に積んだ分は二重に積まない（保留カウンタは2秒で失効させる）。
    const manual = manualDrawRef.current;
    const manualPending = Date.now() - manual.at <= 2000 ? manual.count : 0;
    const drawPlan = planHandDrawFlights({
      addedIds: added,
      handIds: ids,
      manualPending,
      reducedMotion: prefersReducedMotion(),
      inFlight: inFlightRef.current,
    });
    if (drawPlan.manualConsumed > 0) {
      manualDrawRef.current = {
        count: Math.max(0, manual.count - drawPlan.manualConsumed),
        at: manual.at,
      };
    }
    const flyingIds = drawPlan.flights.map((f) => f.id);

    if (dealing) {
      // 配布中は飛翔が1枚ずつ出す。enter / expand を重ねない。
      setEnteringIds([]);
    } else if (added.length > 0 && flightRef.current && !flightRef.current.done) {
      // 飛んでいる最中に届いた → 着地まで隠しておく（二重表示にしない）。
      heldRef.current = Array.from(new Set([...heldRef.current, ...added]));
      setHeldIds(heldRef.current);
      setEnteringIds([]);
    } else if (flyingIds.length > 0) {
      // 能力起点のドロー: 自分で飛翔を積む。着地まで隠す（enter は付けない）。
      if (drawPlan.instant.length > 0) setEnteringIds(drawPlan.instant);
      else setEnteringIds([]);
      heldRef.current = Array.from(new Set([...heldRef.current, ...flyingIds]));
      setHeldIds(heldRef.current);
      queueAbilityDrawFlights(drawPlan.flights);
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

    // 相手席の手札枚数（前回値との差で「誰が出したか」を決める）。
    const opps = (state.players ?? [])
      .filter((p) => p.playerId !== me.playerId)
      .map((p) => ({ playerId: p.playerId, handCount: state.hands?.[p.playerId]?.length ?? 0 }));
    const decreased = opps.filter((o) => {
      const before = prevOppCounts.current[o.playerId];
      return before !== undefined && before > o.handCount;
    });
    const nextCounts: Record<string, number> = {};
    for (const o of opps) nextCounts[o.playerId] = o.handCount;

    // 相手が引いた（能力・手動）: 山札 → 相手席の伏せ札へ飛ばす。
    // 枚数表示は状態が先に反映されているので、発車と同時に増えて見える。
    if (!dealing) {
      const opponentPlan = planOpponentDrawFlights({
        increases: detectHandIncreases(prevOppCounts.current, nextCounts),
        reducedMotion: prefersReducedMotion(),
        inFlight: inFlightRef.current,
      });
      const deckEl = deckTopRef.current;
      if (opponentPlan.flights.length > 0 && deckEl) {
        const deckRect = rectOf(deckEl);
        for (const item of opponentPlan.flights) {
          const timer = window.setTimeout(() => {
            const seatEl = seatRefs.current.get(item.playerId);
            if (!seatEl) return;
            const cardsEl = seatEl.querySelector('[data-testid="seat-cards"]') ?? seatEl;
            addFlight({
              kind: "opponentDraw",
              from: deckRect,
              to: rectOf(cardsEl),
              duration: drawDuration(motionPreference(prefersReducedMotion())),
              rotate: ANIM.drawRotate,
              arc: ANIM.drawArc,
              face: null,
              flipAtLand: false,
              onDone: () => {},
            });
          }, item.delay);
          drawTimersRef.current.push(timer);
        }
      }
    }
    prevOppCounts.current = nextCounts;

    // 捨て札の top が変わった → 出札なら飛翔の着地で新しい top を確定する。
    const top = state.discardPile?.[0] ?? null;
    const topId = top?.id ?? null;
    const prevTop = prevDiscardCard.current;
    prevDiscardCard.current = top;
    const changed = Boolean(prevDiscardId.current && topId && topId !== prevDiscardId.current);
    prevDiscardId.current = topId;
    if (changed && top) {
      const pending = playFlightRef.current;
      if (pending && pending.cardId === top.id) {
        // 自分の出札。着地後なら状態の到着で飛翔の記録だけ畳む（着地時に演出済み）。
        if (pending.landed) playFlightRef.current = null;
      } else if (pending) {
        // 自分の出札が top にならなかった（効果で別の札が載った等）。固まらせず解除する。
        playFlightRef.current = null;
        setDiscardHold(null);
        flashDiscard();
      } else {
        // 相手の出札（手札が減った席が起点）。席が分からなければ従来どおり入れ替えるだけ。
        const seat = decreased[0];
        if (seat) startOpponentFlight(seat.playerId, top, prevTop);
        else flashDiscard();
      }
    }
  }, [
    state,
    me.playerId,
    dealing,
    flashDiscard,
    startOpponentFlight,
    landDraw,
    addFlight,
    queueAbilityDrawFlights,
  ]);

  // 開始演出: 配布は 70ms 間隔で1枚ずつ、山札から手札スロット（と相手席の伏せ札）へ飛ばす。
  // 引くアニメと同じ軌道・同じ 200ms。飛び終わった枚数だけ手札に置き、山札は1枚ごとに沈める。
  // rAF ではなく setTimeout で進める（非アクティブタブでも止まらない）。
  useEffect(() => {
    if (!game) return;
    const mine = game.state.hands?.[me.playerId] ?? [];
    const total = mine.length;
    if (total === 0) {
      setDealCount(0);
      setDealing(false);
      return;
    }
    if (prefersReducedMotion()) {
      // reduced-motion: 飛ばさず、最初から最終状態にする。
      setDealCount(total);
      setDealing(false);
      return;
    }
    setDealing(true);
    setDealCount(0);
    const timers: number[] = [];
    for (let i = 1; i <= total; i += 1) {
      timers.push(
        window.setTimeout(() => {
          const deckEl = deckTopRef.current;
          const panelEl = handPanelRef.current;
          if (!deckEl || !panelEl) {
            // レイアウトが取れないときは飛ばさず、置いたことにする（出しっぱなしにしない）。
            setDealCount(total);
            setDealing(false);
            return;
          }
          const panel = panelEl.getBoundingClientRect();
          const scale = panel.width > 0 ? panel.width / 1344 : 1;
          const originX = panel.left + panelEl.clientLeft * scale;
          const originY = panel.top + panelEl.clientTop * scale;
          const slot = handSlotStageRect(i - 1, total);
          const from = rectOf(deckEl);
          // 山札は1枚ごとに沈める（key を変えて anim-deck-press を作り直す）。
          setDeckPressTick((tick) => tick + 1);
          addFlight({
            kind: "deal",
            from,
            to: {
              x: originX + slot.x * scale,
              y: originY + slot.y * scale,
              width: slot.width * scale,
              height: slot.height * scale,
            },
            duration: drawDuration(motionPreference(false)),
            rotate: ANIM.drawRotate,
            arc: ANIM.drawArc,
            face: null,
            flipAtLand: false,
            onDone: () => setDealCount((cur) => Math.max(cur, i)),
          });
          // 相手席へも同じタイミングで1枚ずつ（配布先は席の伏せ札の位置）。
          for (const opponent of opponentsRef.current) {
            const seatEl = seatRefs.current.get(opponent.playerId);
            if (!seatEl) continue;
            const cardsEl = seatEl.querySelector('[data-testid="seat-cards"]') ?? seatEl;
            addFlight({
              kind: "deal",
              from,
              to: rectOf(cardsEl),
              duration: drawDuration(motionPreference(false)),
              rotate: ANIM.drawRotate,
              arc: ANIM.drawArc,
              face: null,
              flipAtLand: false,
              onDone: () => {},
            });
          }
        }, i * ANIM.deal),
      );
    }
    timers.push(
      window.setTimeout(() => {
        setDealCount(total);
        setDealing(false);
      }, dealTotalMs(total)),
    );
    return () => {
      for (const timer of timers) window.clearTimeout(timer);
    };
  }, [game?.id, me.playerId, addFlight]);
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
      // 対象を選んでいる途中でも、手番が移った／対象が消えたなら待ち状態を残さない。
      const released = releaseStaleSelection({
        selection: { selectedCardId, targetPlayerId, targetCardId },
        isViewerTurn: table.isViewerTurn,
        handIds: hand.map((h) => h.card.id),
      });
      if (released.selectedCardId !== selectedCardId) setSelectedCardId(released.selectedCardId);
      if (released.targetPlayerId !== targetPlayerId) setTargetPlayerId(released.targetPlayerId);
      if (released.targetCardId !== targetCardId) setTargetCardId(released.targetCardId);
    }
  }, [
    game?.state,
    actionData,
    navigation.state,
    actionError,
    hand,
    table.isViewerTurn,
    selectedCardId,
    targetPlayerId,
    targetCardId,
  ]);

  // 手番が自分でなくなった／対戦が終わったら、対象選択の待ち状態をその場で捨てる。
  // releaseStaleSelection は loader 更新時にしか走らないため、Realtime の反映を待たずに解除する。
  useEffect(() => {
    if (table.isViewerTurn && !result.isOver) return;
    if (!selectedCardId && !targetPlayerId && !targetCardId) return;
    setSelectedCardId(NO_PENDING_SELECTION.selectedCardId);
    setTargetPlayerId(NO_PENDING_SELECTION.targetPlayerId);
    setTargetCardId(NO_PENDING_SELECTION.targetCardId);
  }, [table.isViewerTurn, result.isOver, selectedCardId, targetPlayerId, targetCardId]);

  // 退出通知: 状態に載っている「直近の退出者」が変わったときだけ出す（見ている本人は除く）。
  useEffect(() => {
    const left = state?.lastLeft ?? null;
    if (!left || left.playerId === me.playerId) {
      setLeaveNotice(null);
      return;
    }
    setLeaveNotice({ playerId: left.playerId, displayName: left.displayName });
    const timer = window.setTimeout(() => setLeaveNotice(null), 6000);
    return () => window.clearTimeout(timer);
  }, [state?.lastLeft?.playerId, state?.lastLeft?.displayName, me.playerId]);

  // パス通知: 直近のパス（state.lastPassed）が変わったときだけ出す。
  // 自分: 「パスしました」を2秒 / 他の人: 「〈名前〉さんがパスしました」を5秒。
  // turnNumber を識別子にして、同じ人が続けてパスしても出し直せるようにする。
  useEffect(() => {
    const passed = state?.lastPassed ?? null;
    if (!passed) {
      setPassNotice(null);
      return;
    }
    const mine = passed.playerId === me.playerId;
    setPassNotice(mine ? { mine: true } : { mine: false, displayName: passed.displayName });
    const timer = window.setTimeout(
      () => setPassNotice(null),
      mine ? PASS_NOTICE.mine : PASS_NOTICE.others,
    );
    return () => window.clearTimeout(timer);
  }, [state?.lastPassed?.playerId, state?.lastPassed?.turnNumber, me.playerId]);

  // 手番バナーの強調: 手番が変わったときだけ1回点滅させる（初回表示・対戦終了では出さない）。
  useEffect(() => {
    const playerId = table.currentTurnPlayerId;
    const prev = prevTurnPlayerRef.current;
    prevTurnPlayerRef.current = playerId;
    if (!playerId || !prev || prev === playerId || result.isOver) return;
    setTurnFlash(true);
    const timer = window.setTimeout(() => setTurnFlash(false), ANIM.turnFlash);
    return () => window.clearTimeout(timer);
  }, [table.currentTurnPlayerId, result.isOver]);

  // Esc はキャンセル。確認ダイアログが開いていればそれを閉じる。

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (confirmLeave) {
        setConfirmLeave(false);
        return;
      }
      if (drag || dragStartRef.current) {
        // 掴んだまま Esc を押したら、その pointerup では出さない。
        dragStartRef.current = null;
        suppressClickRef.current = true;
        setDrag(null);
      }
      const next = escapeSelection({ selectedCardId, targetPlayerId, targetCardId });
      if (next.targetCardId !== targetCardId) setTargetCardId(next.targetCardId);
      if (next.targetPlayerId !== targetPlayerId) setTargetPlayerId(next.targetPlayerId);
      if (next.selectedCardId !== selectedCardId) setSelectedCardId(next.selectedCardId);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [confirmLeave, drag, targetCardId, targetPlayerId, selectedCardId]);

  const deckEmpty = table.deckCount === 0;
  const discardEmpty = table.discardCount === 0;
  // 場の一番上を残して再シャッフルするので、捨て札が 2 枚以上あれば引ける。
  const canRecycleDiscard = table.discardCount >= 2;
  const drawPossible = !deckEmpty || canRecycleDiscard;
  const canDrawNow = Boolean(game) && result.canAct && !state?.hasDrawnThisTurn && drawPossible;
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

  // パス: 押せる条件と、押せない理由（disabled の title / aria-describedby に出す）。
  // 送信中は二重送信を防ぐためボタンを「送信中…」にして disabled にする。
  const passSubmitting =
    navigation.state !== "idle" && navigation.formData?.get("intent") === "pass";
  const passDisabledReason = !game
    ? "対戦が始まっていません"
    : result.isOver
      ? "対戦は終了しています"
      : !table.isViewerTurn
        ? "自分の手番ではありません（今は相手の手番です）"
        : !state?.hasDrawnThisTurn && drawPossible
          ? "まず山札から引いてください。"
          : null;
  const canPass = passDisabledReason === null;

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
    // 通常の自分の手番は手札の直上（hintLine）にまとめて出すので、ここでは繰り返さない。
    return null;
  })();

  // 手札の直上の案内。相手の手番・終了後は null（案内もステップ行も出さない）。
  const hintLine = handHintLine({
    isViewerTurn: table.isViewerTurn,
    isOver: result.isOver,
    top: discardTopView,
    selectedCard: selected?.card ?? null,
  });

  return (
    <div className="flex h-dvh w-full items-center justify-center overflow-hidden bg-table-bg text-table-ink">
      <div
        className="relative shrink-0 bg-table-bg"
        data-dragging={drag ? "true" : undefined}
        data-audio-cue={lastAudioCue ?? undefined}
        style={{
          width: 1440,
          height: 900,
          transform: `scale(${stageScale})`,
          transformOrigin: "center center",
        }}
      >
        <header className="mx-auto flex h-[88px] w-full max-w-[1440px] items-center px-12">
          <div className="flex items-baseline gap-4">
            <span className="font-display text-[23px] leading-none text-table-ink">Numeris</span>
            <span className="text-[12px] font-medium text-table-ink-muted">友だちと、ひと勝負。</span>
          </div>
          <div className="flex flex-1 justify-center">
            <Pill tone="panel" className="w-[322px]" data-testid="room-code">
              {`ROOM  ${room.code}   /   ${playerCount}人で対戦中`}
            </Pill>
          </div>
          <div className="flex items-center gap-2">
            <BgmToggle screen="game" roomId={room.id} />
            <button
              type="button"
              onClick={() => {
                const next = !showRules;
                setShowRules(next);
                // ルールパネルは試合に紐づかない UI なので game_id は null。
                logUi(next ? "open-rules" : "close-rules", {}, null);
              }}
              className="h-[38px] w-[84px] rounded-btn border border-table-border text-[13px] font-medium text-table-ink hover:bg-table-pill"
            >
              ルール
            </button>
            <button
              type="button"
              onClick={() => {
                // 対戦が終わっている／始まっていないときは確認しない（失うものが無い）。
                if (!game || result.isOver) {
                  submit({ intent: "leave_room", actionId: startLeave() }, { method: "post" });
                  return;
                }
                setConfirmLeave(true);
              }}
              data-testid="leave-button"
              className="inline-flex h-[38px] w-[110px] items-center justify-center rounded-btn border border-table-border text-[13px] font-medium text-table-ink hover:bg-table-pill"
            >
              退出
            </button>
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
                left: 250,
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
                <div
                  key={o.playerId}
                  ref={(el) => {
                    if (el) seatRefs.current.set(o.playerId, el);
                    else seatRefs.current.delete(o.playerId);
                  }}
                  className="absolute z-20"
                  style={pos}
                  data-opponent-seat={o.playerId}
                >
                  <OpponentSeat
                    displayName={o.displayName}
                    handCount={o.handCount}
                    isTurn={o.playerId === table.currentTurnPlayerId}
                    placement={i < 2 ? "top" : "side"}
                    selectable={needsPlayer && result.canAct}
                    onSelect={() => {
                      setTargetPlayerId(o.playerId);
                      logUi("select-target-player", { targetPlayerId: o.playerId });
                    }}
                  />
                </div>
              );
            })}

            {/* 手番ピル 224×34（卓の内側・上席と重ならない位置） */}
            {game ? (
              <div
                className={[
                  "absolute z-30 flex items-center justify-center rounded-pill bg-table-accent text-[14px] font-bold text-table-accent-ink",
                  turnFlash ? "anim-turn-flash" : "",
                ]
                  .filter(Boolean)
                  .join(" ")}
                style={{ left: 560, top: 138, width: 224, height: 34 }}
                data-testid="turn-pill"
                data-turn-flash={turnFlash ? "true" : undefined}
              >
                {table.isViewerTurn
                  ? "あなたの手番"
                  : `${table.currentTurnDisplayName ?? "相手"} の手番`}
              </div>
            ) : null}

            <span
              className="absolute z-10 text-[12px] font-medium text-felt-muted"
              style={{ left: 938, top: 218 }}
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
                        left: 250,
                        top: 126,
                        width: 844,
                        height: 342,
                        borderRadius: 171,
                        borderColor: active
                          ? "var(--color-table-accent)"
                          : "var(--color-table-border)",
                        background: active ? "rgba(158,52,44,0.12)" : "transparent",
                      }}
                      data-testid="drop-zone"
                    />
                  );
                })()
              : null}

            {/* 山札 */}
            {!deckEmpty ? (
              <div
                className={`absolute z-20${dealing ? " anim-shuffle" : ""}`}
                style={{ left: 541, top: 224 }}
                data-testid="deck-stack"
                data-deck-press={dealing || deckPress ? "true" : undefined}
              >
                {/* 配布中は1枚ごとに key を変えて anim-deck-press を作り直す。 */}
                <div
                  key={dealing ? `deal-${deckPressTick}` : "steady"}
                  className={dealing || deckPress ? "anim-deck-press" : undefined}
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
                          <span className="text-[23px] font-bold text-card-ink">T</span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            ) : (
              <div
                className="absolute z-20 flex items-center justify-center rounded-card border border-dashed border-felt-muted text-[11px] text-felt-muted"
                style={{ left: 541, top: 254, width: 84, height: 60 }}
                data-testid="deck-empty"
              >
                山札なし
              </div>
            )}

            {/* 引くボタン 124×34 */}
            <Form
              method="post"
              className="absolute z-20"
              style={{ left: 529, top: 359 }}
              onSubmit={() => {
                if (canDrawNow) startDrawFlight();
                cancelPendingSelection();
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
                    ? "text-felt-ink"
                    : "cursor-not-allowed border-felt-muted bg-table-felt text-felt-muted",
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
              className="absolute z-20 text-center text-[11px] font-medium text-felt-muted"
              style={{ left: 449, top: 400, width: 284 }}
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
              ref={discardPileRef}
              className="absolute z-20"
              style={{ left: 709, top: 216 }}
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
                  className="flex items-center justify-center rounded-card-out border border-dashed border-felt-muted text-[11px] text-felt-muted"
                  style={{ width: 92, height: 132 }}
                >
                  場なし
                </div>
              )}
            </div>

            <div
              className="absolute z-20 text-center text-[12px] font-medium text-felt-ink"
              style={{ left: 684, top: 365, width: 142 }}
            >
              {discardTopView ? cardFaceLabel(discardTopView) : "場のカード（なし）"}
            </div>

            <div
              className="absolute z-20 flex items-center justify-center rounded-pill-sm text-[11px] font-medium"
              style={{
                left: 704,
                top: 402,
                width: 102,
                height: 26,
                background: "var(--color-table-draw)",
                color: "var(--color-card-ink)",
              }}
            >
              いまの色：
              {discardTopView ? colorLabel(discardTopView.color) : "なし"}
            </div>

            {!everLoaded && navigation.state !== "idle" ? <GameTableSkeleton /> : null}

            {/* 勝敗パネル */}
            {result.isOver ? (
              <ResultPanel
                result={result}
                wins={me.wins}
                onBackToRoom={() => {
                  window.location.href = href("/rooms/:roomID", { roomID: room.code });
                }}
              />
            ) : null}

            {/* ガイド行（状態メッセージの唯一の場所） */}
            {guideMessage ? (
              <p
                className="absolute z-20 text-center text-[15px] font-medium text-table-ink"
                style={{ left: 412, top: 476, width: 520 }}
                data-testid="guide"
              >
                {guideMessage}
              </p>
            ) : null}
          </div>

          {/* 手札の直上。手番と出せる条件を1行にまとめ、対象選択中は同じ場所に操作を出す。 */}
          <div
            className="mt-1 flex h-[22px] items-center"
            style={{ paddingLeft: 258 }}
            data-testid="hint-row"
            data-viewer-turn={table.isViewerTurn ? "true" : undefined}
          >
            {stepLabel && result.canAct && table.isViewerTurn ? (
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
            ) : hintLine ? (
              <div className="flex items-center gap-2" data-testid="playable-hint">
                <span className="text-[13px] font-bold text-table-ink">{hintLine}</span>
                <span className="text-[11px] text-table-ink-muted">
                  （出せる札 {playableCount}枚）
                </span>
              </div>
            ) : null}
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
              手札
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

            {/* 手札カードはパネル中央に並べる（選択中は持ち上げ） */}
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
                    ref={(el) => {
                      if (el) handCardRefs.current.set(h.card.id, el);
                      else handCardRefs.current.delete(h.card.id);
                    }}
                    data-hand-slot={i}
                    data-hand-card-id={h.card.id}
                    data-held={heldIds.includes(h.card.id) ? "true" : undefined}
                    className={[
                      "absolute touch-none select-none rounded-card-out",
                      expanding ? "anim-slot-expand" : "",
                      !expanding && enteringIds.includes(h.card.id) ? "anim-card-enter" : "",
                      flippingIds.includes(h.card.id) ? "anim-flip anim-glow" : "",
                      h.playable && result.canAct && !dealing
                        ? "ring-2 ring-table-accent brightness-105"
                        : "",
                      dealing ? "ring-1 ring-table-border" : "",
                    ]
                      .filter(Boolean)
                      .join(" ")}
                    style={{
                      // 位置は transform で持つ（カードを出したとき末尾が詰まる動きを transform で見せる）。
                      left: handGroupLeft(handView.length),
                      top: HAND_SLOT.top,
                      visibility: heldIds.includes(h.card.id) ? "hidden" : undefined,
                      transform: `translate(${i * HAND_SLOT.pitch}px, ${
                        isDragging ? -drag.lift : lifted ? -12 : 0
                      }px) scale(${isDragging ? 1.05 : 1})`,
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
                      playableBadge={h.playable && result.canAct && !dealing}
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
                          logUi("select-target-card", { targetCardId: h.card.id });
                          return;
                        }
                        if (!h.playable) return;
                        setSelectedCardId((cur) => (cur === h.card.id ? null : h.card.id));
                        logUi("select-card", { cardId: h.card.id });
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

            {/* 主CTA 238×56（カードを選んだときだけ出す）。選択中は手札の近く（選んだカードの真下）へ移す。 */}
            {selected ? (
              <Form
                method="post"
                className="absolute z-20"
                style={{ left: ctaLeft, top: ctaTop }}
                data-testid="play-form"
                data-cta-position={selectedIndex >= 0 ? "hand" : "panel"}
                onSubmit={() => {
                  if (!readyToPlay) return;
                  // 送信と同時に手札から消す（飛び立ちと同時に末尾が詰まる）。
                  setOptimistic({ removedId: selected.card.id, top: selected.card });
                  startPlayFlight(selected.card, selected.card.id);
                }}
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
                  {needsPlayer
                    ? "相手を選んでください"
                    : needsCard && !targetCardId
                      ? "対象を選んでください"
                      : "カードを出す"}
                </button>
              </Form>
            ) : null}

            <Form
              method="post"
              className="absolute z-20"
              style={{ left: 1078, top: 124 }}
              data-testid="pass-form"
              onSubmit={() => {
                // パス後は対象選択の待ち状態を必ず解除する（selection.ts の解除を通す）。
                cancelPendingSelection();
              }}
            >
              <input type="hidden" name="intent" value="pass" />
              <button
                type="submit"
                disabled={!canPass || passSubmitting}
                aria-disabled={!canPass || passSubmitting}
                title={passDisabledReason ?? "パスして手番を次へ送ります"}
                aria-describedby="pass-reason"
                data-testid="pass-button"
                data-pass-state={passSubmitting ? "sending" : canPass ? "ready" : "disabled"}
                className={[
                  "h-[34px] w-[238px] rounded-card-out border border-table-border text-[12px] font-medium text-table-ink",
                  canPass && !passSubmitting ? "hover:bg-table-pill" : "",
                  "disabled:cursor-not-allowed disabled:text-table-ink-muted",
                ]
                  .filter(Boolean)
                  .join(" ")}
              >
                {passSubmitting ? (
                  <span className="inline-flex items-center justify-center gap-2">
                    <span
                      aria-hidden="true"
                      className="anim-spin inline-block h-[10px] w-[10px] rounded-full border border-table-border border-t-table-accent"
                    />
                    送信中…
                  </span>
                ) : (
                  "パス"
                )}
              </button>
              <span id="pass-reason" className="sr-only" data-testid="pass-reason">
                {passDisabledReason ?? "パスできます"}
              </span>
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
                onClick={() => {
                  setShowRules(false);
                  logUi("close-rules", {}, null);
                }}
                className="mt-4 h-9 rounded-btn border border-table-border px-3 text-[13px] text-table-ink"
              >
                閉じる
              </button>
            </div>
          </div>
        ) : null}

        {/* 通知（パス・退出）は右上に縦に積む。absolute を重ねると同時に出たとき隠れる。 */}
        <div className="pointer-events-none absolute right-12 top-[96px] z-40 flex w-[420px] flex-col items-end gap-2">
          {passNotice ? (
            <output
              aria-live="polite"
              data-testid="pass-notice"
              data-pass-notice={passNotice.mine ? "mine" : "others"}
              className="flex items-center gap-2 rounded-btn border border-table-border bg-table-panel px-4 py-2"
            >
              <span className="inline-flex items-center rounded-badge bg-table-pill px-2.5 py-1 text-[10px] font-bold tracking-[0.08em] text-table-accent">
                PASS
              </span>
              <p className="text-[13px] text-table-ink">
                {passNotice.mine ? "パスしました" : `${passNotice.displayName}さんがパスしました`}
              </p>
            </output>
          ) : null}

          {leaveNotice ? (
            <div
              role="status"
              aria-live="polite"
              data-testid="leave-notice"
              className="flex items-center gap-2 rounded-btn border border-table-border bg-table-panel px-4 py-2"
            >
              <span className="inline-flex items-center rounded-badge bg-table-pill px-2.5 py-1 text-[10px] font-bold tracking-[0.08em] text-table-accent">
                LEAVE
              </span>
              <p className="text-[13px] text-table-ink">
                {leaveNotice.displayName} さんが退出しました
              </p>
            </div>
          ) : null}
        </div>

        {confirmLeave ? (
          <div
            className="absolute inset-0 z-[60] flex items-center justify-center"
            style={{ background: "rgba(11, 26, 23, 0.72)" }}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-labelledby="leave-confirm-title"
              aria-describedby="leave-confirm-detail"
              data-testid="leave-confirm"
              className="w-[460px] rounded-panel border border-table-border bg-table-panel px-8 py-7"
            >
              <h2 id="leave-confirm-title" className="text-[20px] font-bold text-table-ink">
                退出しますか？
              </h2>
              <p
                id="leave-confirm-detail"
                className="mt-3 text-[13px] leading-relaxed text-table-ink-muted"
              >
                退出すると負けになります。よろしいですか？
              </p>
              <div className="mt-6 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setConfirmLeave(false)}
                  data-testid="leave-cancel"
                  className="h-[40px] rounded-btn border border-table-border px-4 text-[13px] font-medium text-table-ink hover:bg-table-pill"
                >
                  キャンセル
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setConfirmLeave(false);
                    submit({ intent: "leave_room", actionId: startLeave() }, { method: "post" });
                  }}
                  data-testid="leave-confirm-ok"
                  className="h-[40px] rounded-btn bg-table-accent px-5 text-[13px] font-bold text-table-accent-ink hover:brightness-105"
                >
                  退出する
                </button>
              </div>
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

      {/* 飛翔体（fixed なのでステージの拡縮に影響されない）。引く・配布・自分の出札・相手の出札で共通。 */}
      {flights.map((spec) => (
        <CardFlight key={spec.key} spec={spec} />
      ))}
    </div>
  );
}
