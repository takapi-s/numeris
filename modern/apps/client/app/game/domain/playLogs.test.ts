import { describe, expect, it } from "vitest";
import type { AbilityDefinition } from "../abilities/AbilityTypes";
import { Game, makeInitialState } from "./Game";
import type { GameCard, GameState } from "./GameState";
import { MAX_EVENTS_PER_GAME, buildPlayLogs } from "./playLogs";

const card = (id: string, color: GameCard["color"] = "red", number = 1): GameCard => ({
  id,
  color,
  number,
});

const abilities: AbilityDefinition[] = [
  { name: "copy", title: "コピー", onPlayEffects: [{ type: "copyPreviousOnPlay" }] },
  { name: "curse", title: "呪い", onPlayEffects: [{ type: "transformOwnCardAbility", to: "reaper" }] },
  { name: "give", title: "プレゼント", onPlayEffects: [{ type: "giveCardToTarget" }] },
  { name: "reaper", title: "死神", canPlayRule: { type: "never" } },
];

function base(hand: GameCard[], discard?: GameCard[]): GameState {
  const state = makeInitialState({
    players: [
      { playerId: "p1", displayName: "One" },
      { playerId: "p2", displayName: "Two" },
    ],
    deck: [card("seed-1"), card("seed-2"), card("seed-3")],
  });
  state.hands.p1 = hand;
  state.hands.p2 = [card("p2-a", "blue", 5)];
  state.discardPile = discard ?? [card("top", "red", 1)];
  return state;
}

function playAndLog(
  state: GameState,
  cardId: string,
  options?: { targetCardId?: string; targetPlayerId?: string },
  seqStart = 1,
) {
  const previous = structuredClone(state);
  const game = Game.from(state, abilities);
  game.playCard("p1", cardId, options);
  return buildPlayLogs({
    previousState: previous,
    nextState: game.getState(),
    actorPlayerId: "p1",
    intent: { type: "play", cardId, ...options },
    seqStart,
  });
}

describe("buildPlayLogs", () => {
  it("ドローは card_drawn 1 行", () => {
    const state = base([card("h1", "red", 2), card("h2", "red", 3)]);
    state.deck = [card("d-1", "green", 4), card("d-2", "green", 5)];
    const previous = structuredClone(state);
    const game = Game.from(state, abilities);
    game.draw("p1");

    const rows = buildPlayLogs({
      previousState: previous,
      nextState: game.getState(),
      actorPlayerId: "p1",
      intent: { type: "draw" },
      seqStart: 5,
    });

    expect(rows).toHaveLength(1);
    expect(rows[0]?.type).toBe("card_drawn");
    expect(rows[0]?.payload.seq).toBe(5);
    expect(rows[0]?.payload.handCountAfter).toBe(3);
  });

  it("最後の1枚を出したら card_played と win_checked（played_last_card）", () => {
    const rows = playAndLog(base([card("last", "red", 1)]), "last");

    const types = rows.map((row) => row.type);
    expect(types).toContain("card_played");
    expect(types).toContain("win_checked");
    const win = rows.find((row) => row.type === "win_checked");
    expect(win?.payload.reason).toBe("played_last_card");
    expect(win?.payload.winnerPlayerId).toBe("p1");
  });

  it("giveCard で0枚になったら card_given と win_checked（hand_empty_by_effect）", () => {
    const rows = playAndLog(
      base([{ ...card("give", "red", 1), abilityName: "give" }, card("hand-over", "red", 2)]),
      "give",
      { targetCardId: "hand-over", targetPlayerId: "p2" },
    );

    const given = rows.find((row) => row.type === "card_given");
    expect(given?.payload.cardId).toBe("hand-over");
    expect(given?.payload.targetPlayerId).toBe("p2");

    const win = rows.find((row) => row.type === "win_checked");
    expect(win?.payload.reason).toBe("hand_empty_by_effect");
    expect(win?.payload.winnerPlayerId).toBe("p1");
  });

  it("copy の abilityEvents が card_played に載り、ability_triggered に via=copy が残る", () => {
    const copyCard: GameCard = { id: "copy-1", color: "red", number: 2, abilityName: "copy" };
    const state = base([copyCard, card("victim", "red", 3)], [
      { id: "source-curse", color: "red", number: 2, abilityName: "curse" },
    ]);

    const rows = playAndLog(state, "copy-1", { targetCardId: "victim" });

    const played = rows.find((row) => row.type === "card_played");
    const events = played?.payload.abilityEvents as Array<{ via: string; skippedReason: string | null }>;
    expect(events[0]?.via).toBe("copy");
    expect(events[0]?.skippedReason).toBeNull();

    const triggered = rows.find((row) => row.type === "ability_triggered");
    expect(triggered?.payload.via).toBe("copy");
    expect(triggered?.payload.sourceAbility).toBe("curse");
  });

  it("対象を渡さなかった copy は skippedReason が残る（play 自体は成立）", () => {
    const copyCard: GameCard = { id: "copy-2", color: "red", number: 2, abilityName: "copy" };
    const state = base([copyCard, card("keep", "red", 4)], [
      { id: "source-curse", color: "red", number: 2, abilityName: "curse" },
    ]);

    const rows = playAndLog(state, "copy-2");

    const triggered = rows.find((row) => row.type === "ability_triggered");
    expect(triggered?.payload.skippedReason).toBe("変えるカードを選んでください。");
  });

  it("seq は単調増加し、対象選択は target_selected として残る", () => {
    const rows = playAndLog(
      base([{ ...card("give", "red", 1), abilityName: "give" }, card("hand-over", "red", 2)]),
      "give",
      { targetCardId: "hand-over", targetPlayerId: "p2" },
      10,
    );

    const seqs = rows.map((row) => row.payload.seq as number);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    expect(new Set(seqs).size).toBe(seqs.length);
    expect(seqs[0]).toBe(10);
    expect(rows.some((row) => row.type === "target_selected")).toBe(true);
  });

  it("上限（1,000行）を超える行は作らない", () => {
    const rows = playAndLog(
      base([{ ...card("give", "red", 1), abilityName: "give" }, card("hand-over", "red", 2)]),
      "give",
      { targetCardId: "hand-over", targetPlayerId: "p2" },
      1,
    );
    const limited = buildPlayLogs({
      previousState: base([{ ...card("give", "red", 1), abilityName: "give" }, card("hand-over", "red", 2)]),
      nextState: base([{ ...card("give", "red", 1), abilityName: "give" }, card("hand-over", "red", 2)]),
      actorPlayerId: "p1",
      intent: { type: "play", cardId: "give", targetCardId: "hand-over", targetPlayerId: "p2" },
      seqStart: 1,
      remaining: 2,
    });
    expect(rows.length).toBeGreaterThan(0);
    expect(limited.length).toBeLessThanOrEqual(2);
    expect(MAX_EVENTS_PER_GAME).toBe(1000);
  });

  it("actionId が全行の payload に同じ値で載る（ui_events と突合できる）", () => {
    const state = base([card("give", "red", 1), card("hand-over", "red", 2)]);
    state.hands.p1 = [{ ...card("give", "red", 1), abilityName: "give" }, card("hand-over", "red", 2)];
    const previous = structuredClone(state);
    const game = Game.from(state, abilities);
    game.playCard("p1", "give", { targetCardId: "hand-over", targetPlayerId: "p2" });

    const rows = buildPlayLogs({
      previousState: previous,
      nextState: game.getState(),
      actorPlayerId: "p1",
      intent: { type: "play", cardId: "give", targetCardId: "hand-over", targetPlayerId: "p2" },
      seqStart: 1,
      actionId: "act-xyz",
    });

    expect(rows.length).toBeGreaterThan(1);
    for (const row of rows) {
      expect(row.payload.actionId).toBe("act-xyz");
    }
  });

  it("E2E の操作は payload.e2e = true で印が付く", () => {
    const rows = playAndLog(base([card("last3", "red", 1)]), "last3");
    const withoutFlag = rows.every((row) => row.payload.e2e === undefined);
    expect(withoutFlag).toBe(true);

    const state = base([card("last4", "red", 1)]);
    const previous = structuredClone(state);
    const game = Game.from(state, abilities);
    game.playCard("p1", "last4");
    const marked = buildPlayLogs({
      previousState: previous,
      nextState: game.getState(),
      actorPlayerId: "p1",
      intent: { type: "play", cardId: "last4" },
      seqStart: 1,
      e2e: true,
    });
    expect(marked.every((row) => row.payload.e2e === true)).toBe(true);
  });

  it("999 行まで書ける（上限は 1,000）", () => {
    const rows = buildPlayLogs({
      previousState: base([card("last9", "red", 1)]),
      nextState: base([card("last9", "red", 1)]),
      actorPlayerId: "p1",
      intent: { type: "draw" },
      seqStart: 1,
      remaining: MAX_EVENTS_PER_GAME - 1,
    });
    expect(rows).toHaveLength(1);
    // remaining が 0 なら 1 行も書かない（呼び出し側が log_truncated を残す）
    const none = buildPlayLogs({
      previousState: base([card("last10", "red", 1)]),
      nextState: base([card("last10", "red", 1)]),
      actorPlayerId: "p1",
      intent: { type: "draw" },
      seqStart: 1,
      remaining: 0,
    });
    expect(none).toHaveLength(0);
  });

  it("禁止キーは payload に入らない（actorPlayerId / cardId のみ）", () => {
    const rows = playAndLog(base([card("last2", "red", 1)]), "last2");
    for (const row of rows) {
      for (const key of Object.keys(row.payload)) {
        expect(["email", "password", "token", "cookie", "secret", "ip"]).not.toContain(
          key.toLowerCase(),
        );
      }
    }
  });
});
