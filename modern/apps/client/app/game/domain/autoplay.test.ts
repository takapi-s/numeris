import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import type { AbilityDefinition } from "../abilities/AbilityTypes";
import { Game, makeInitialState } from "./Game";
import type { GameCard, GameState } from "./GameState";
import {
  DECK_CARD_COUNT,
  buildAbilityDefinitions,
  buildProductionDeck,
  cardSignature,
  checkCardConservation,
  checkZeroHands,
  isCardPlayable,
  listLegalPlays,
  runAutoplayGame,
  totalCardCount,
} from "./autoplay";

const abilitiesByNameOf = (abilities: AbilityDefinition[]) =>
  new Map(abilities.map((ability) => [ability.name, ability]));

const card = (id: string, color: GameCard["color"] = "red", number = 1): GameCard => ({
  id,
  color,
  number,
});

/** シードと同じ表（NormalDeck.csv）を読む。 */
async function loadAbilityCounts(): Promise<Map<string, number>> {
  const csv = await readFile(
    new URL("../../../../../packages/db/seeds/data/NormalDeck.csv", import.meta.url),
    "utf8",
  );
  const counts = new Map<string, number>();
  for (const line of csv
    .split(/\r?\n/)
    .slice(1)
    .filter((row) => row.trim().length > 0)) {
    const cells = line.split(",");
    counts.set(cells[0]?.trim() ?? "", Number(cells[4]));
  }
  return counts;
}

function gameFixture(): { state: GameState; abilities: AbilityDefinition[] } {
  const abilities: AbilityDefinition[] = [
    { name: "give", title: "give", onPlayEffects: [{ type: "giveCardToTarget" }] },
    { name: "drop", title: "drop", onPlayEffects: [{ type: "discardOwnCard" }] },
    { name: "reaper", title: "reaper", canPlayRule: { type: "never" } },
    {
      name: "rainbow",
      title: "rainbow",
      traitEffects: [{ type: "canPlayOverride", value: "always" }],
    },
  ];
  // 本番と同じ 60 枚（3 色 × 10 数字 × 2 枚）でないと保存則の検査が意味を持たない。
  const deck: GameCard[] = [];
  let seq = 0;
  for (const color of ["red", "green", "blue"] as const) {
    for (let number = 0; number <= 9; number++) {
      for (let copy = 0; copy < 2; copy++) {
        deck.push(card(`c_${seq++}`, color, number));
      }
    }
  }
  const state = makeInitialState({
    players: [
      { playerId: "p1", displayName: "One" },
      { playerId: "p2", displayName: "Two" },
    ],
    deck,
  });
  state.discardPile = [card("top", "red", 1)];
  return { state, abilities };
}

describe("自動プレイ: 不変条件", () => {
  it("シード付きで 60 試合（2/3/4/5 人）回して異常が出ない", async () => {
    const abilityCounts = await loadAbilityCounts();
    const abilities = buildAbilityDefinitions(abilityCounts);

    for (let i = 0; i < 60; i++) {
      const playerCount = ([2, 3, 4, 5] as const)[i % 4] ?? 2;
      const result = runAutoplayGame({
        seed: 7000 + i,
        playerCount,
        abilities,
        abilityCounts,
      });

      expect(result.anomalies, `seed=${result.seed} ${JSON.stringify(result.anomalies)}`).toEqual(
        [],
      );
      expect(["finished", "draw"]).toContain(result.status);
      expect(totalCardCount(result.finalState)).toBe(DECK_CARD_COUNT);
      if (result.status === "finished") {
        const winner = result.finalState.winnerPlayerId;
        expect(winner).not.toBeNull();
        expect(result.finalState.hands[winner ?? ""]).toHaveLength(0);
      }
    }
  });

  it("5 人でも初期配布 7×5 で 60 枚のまま決着する", async () => {
    const abilityCounts = await loadAbilityCounts();
    const abilities = buildAbilityDefinitions(abilityCounts);

    // 初期配布: 7 枚 × 5 人 + 場 1 枚 = 36 枚（残り 24 枚が山札）で 60 枚を保つ。
    const initialDeck = buildProductionDeck(abilityCounts);
    const initial = makeInitialState({
      players: [1, 2, 3, 4, 5].map((n) => ({ playerId: `p${n}`, displayName: `P${n}` })),
      deck: initialDeck,
    });
    expect(Object.values(initial.hands).map((hand) => hand.length)).toEqual([7, 7, 7, 7, 7]);
    expect(totalCardCount(initial)).toBe(DECK_CARD_COUNT);

    for (let i = 0; i < 12; i++) {
      const result = runAutoplayGame({
        seed: 9000 + i,
        playerCount: 5,
        abilities,
        abilityCounts,
      });

      expect(result.playerCount).toBe(5);
      expect(result.anomalies, `seed=${result.seed} ${JSON.stringify(result.anomalies)}`).toEqual(
        [],
      );
      expect(["finished", "draw"]).toContain(result.status);
      expect(Object.keys(result.finalState.hands)).toHaveLength(5);
      expect(totalCardCount(result.finalState)).toBe(DECK_CARD_COUNT);
      if (result.status === "finished") {
        const winner = result.finalState.winnerPlayerId;
        expect(winner).not.toBeNull();
        expect(result.finalState.hands[winner ?? ""]).toHaveLength(0);
      }
    }
  });

  it("同じシードなら同じ試合になる（再現可能）", async () => {
    const abilityCounts = await loadAbilityCounts();
    const abilities = buildAbilityDefinitions(abilityCounts);
    const options = { seed: 4242, playerCount: 2 as const, abilities, abilityCounts };

    const first = runAutoplayGame(options);
    const second = runAutoplayGame(options);

    expect(second.actionsLog).toEqual(first.actionsLog);
    expect(second.status).toBe(first.status);
    expect(second.winnerPlayerId).toBe(first.winnerPlayerId);
    expect(cardSignature(second.finalState)).toBe(cardSignature(first.finalState));
  });

  it("上限に達したら unfinished として FAIL する", async () => {
    const abilityCounts = await loadAbilityCounts();
    const abilities = buildAbilityDefinitions(abilityCounts);

    const result = runAutoplayGame({
      seed: 10,
      playerCount: 2,
      abilities,
      abilityCounts,
      maxActions: 2,
    });

    expect(result.status).toBe("playing");
    expect(result.anomalies.map((anomaly) => anomaly.kind)).toContain("unfinished");
  });

  it("draw-first（毎ターン引く）は決着しないことを再現できる", async () => {
    const abilityCounts = await loadAbilityCounts();
    const abilities = buildAbilityDefinitions(abilityCounts);

    const result = runAutoplayGame({
      seed: 1,
      playerCount: 2,
      abilities,
      abilityCounts,
      drawPolicy: "drawFirst",
      maxActions: 300,
    });

    // 引く1枚と出す1枚が相殺して手札が減らない。エンジンの進行不能ではなく、
    // 「毎ターン必ず引く」戦略の性質（既定の playFirst では決着する）。
    expect(result.status).toBe("playing");
    expect(result.anomalies.map((anomaly) => anomaly.kind)).toContain("unfinished");
  });

  it("「出して勝つ」と「渡して/捨てて勝つ」の両方の決着が起きる", async () => {
    const abilityCounts = await loadAbilityCounts();
    const abilities = buildAbilityDefinitions(abilityCounts);
    const reasons = new Set<string>();

    for (let i = 0; i < 40; i++) {
      const result = runAutoplayGame({
        seed: 9000 + i,
        playerCount: 2,
        abilities,
        abilityCounts,
      });
      const last = result.actionsLog.at(-1);
      if (result.status === "finished" && last?.winReason) reasons.add(last.winReason);
    }

    expect(reasons.has("played_last_card")).toBe(true);
    expect(reasons.has("hand_empty_by_effect")).toBe(true);
  });
});

describe("自動プレイ: 検査そのものが壊れた状態を検出する", () => {
  it("カードが 1 枚消えたら保存則違反を返す", () => {
    const { state } = gameFixture();
    const expected = cardSignature(state);
    expect(checkCardConservation(state, expected)).toBeNull();

    state.hands.p1?.pop();
    const problem = checkCardConservation(state, expected);
    expect(problem).toContain("60 ではありません");
  });

  it("同じカードが 2 枚に増えたら内訳の変化として返す", () => {
    const { state } = gameFixture();
    const expected = cardSignature(state);
    const doubled = state.hands.p1?.[0];
    const replaced = state.hands.p2?.[0];
    if (!doubled || !replaced) throw new Error("fixture is missing a card");

    // 枚数は 60 のまま、ID だけ重複・欠落させる。
    state.hands.p2[0] = { ...doubled };
    const problem = checkCardConservation(state, expected);
    expect(problem).toContain("カードの内訳が変わりました");
  });

  it("手札 0 なのに playing のままなら違反を返す", () => {
    const { state } = gameFixture();
    state.hands.p1 = [];
    expect(checkZeroHands(state)).toContain("status=playing");
  });
});

describe("自動プレイ: 合法手の生成", () => {
  it("対象が残っていない giveCard は合法手にしない（playCard の throw を避ける）", () => {
    const { state, abilities } = gameFixture();
    state.hands.p1 = [{ ...card("give-1", "red", 1), abilityName: "give" }];

    const plays = listLegalPlays(state, "p1", abilitiesByNameOf(abilities));

    expect(plays).toEqual([]);
  });

  it("対象が残っていれば giveCard を合法手にし、相手とカードを選ぶ", () => {
    const { state, abilities } = gameFixture();
    state.hands.p1 = [{ ...card("give-1", "red", 1), abilityName: "give" }, card("keep", "red", 2)];

    const plays = listLegalPlays(state, "p1", abilitiesByNameOf(abilities));
    const play = plays.find((candidate) => candidate.card.id === "give-1");

    expect(play).toBeDefined();
    expect(play?.options?.targetCardId).toBe("keep");
    expect(play?.options?.targetPlayerId).toBe("p2");
  });

  it("reaper は場に合っていても出せない", () => {
    const { state, abilities } = gameFixture();
    const reaper = { ...card("reaper-1", "red", 1), abilityName: "reaper" };
    state.hands.p1 = [reaper];

    expect(isCardPlayable(state, reaper, abilitiesByNameOf(abilities))).toBe(false);
  });

  it("rainbow は色も数字も合わなくても出せる", () => {
    const { state, abilities } = gameFixture();
    const rainbow = { ...card("rainbow-1", "blue", 9), abilityName: "rainbow" };
    state.hands.p1 = [rainbow];

    expect(isCardPlayable(state, rainbow, abilitiesByNameOf(abilities))).toBe(true);
  });

  it("合法手を選んで playCard が例外を出さない（対象つき効果）", () => {
    const { state, abilities } = gameFixture();
    state.hands.p1 = [
      { ...card("drop-1", "red", 1), abilityName: "drop" },
      card("drop-target", "red", 3),
    ];
    const game = Game.from(state, abilities);
    const play = listLegalPlays(game.getState(), "p1", abilitiesByNameOf(abilities))[0];

    expect(play).toBeDefined();
    expect(() => game.playCard("p1", play?.card.id ?? "", play?.options)).not.toThrow();
  });
});
