import { describe, expect, it } from "vitest";
import { ANIM } from "./animation";
import {
  MAX_DRAW_FLIGHTS,
  detectHandIncreases,
  planHandDrawFlights,
  planOpponentDrawFlights,
} from "./drawFlights";

describe("能力起点のドロー: 自分の手札の飛翔", () => {
  it("増えた枚数だけ飛翔を積み、70msずつずらす", () => {
    const plan = planHandDrawFlights({
      addedIds: ["c7", "c8"],
      handIds: ["c1", "c2", "c3", "c4", "c5", "c6", "c7", "c8"],
      manualPending: 0,
      reducedMotion: false,
    });
    expect(plan.flights).toEqual([
      { id: "c7", index: 6, delay: 0 },
      { id: "c8", index: 7, delay: ANIM.deal },
    ]);
    expect(plan.instant).toEqual([]);
    expect(plan.manualConsumed).toBe(0);
  });

  it("手動ドローで既に積んだ1枚は二重に積まない", () => {
    const plan = planHandDrawFlights({
      addedIds: ["c8"],
      handIds: ["c0", "c8"],
      manualPending: 1,
      reducedMotion: false,
    });
    expect(plan.flights).toEqual([]);
    expect(plan.manualConsumed).toBe(1);
  });

  it("手動ドローと能力ドローが同じ更新に来たら、手動分だけ消費して残りを飛ばす", () => {
    const plan = planHandDrawFlights({
      addedIds: ["c8", "c9", "c10"],
      handIds: ["c0", "c8", "c9", "c10"],
      manualPending: 1,
      reducedMotion: false,
    });
    expect(plan.flights.map((f) => f.id)).toEqual(["c9", "c10"]);
    expect(plan.flights.map((f) => f.delay)).toEqual([0, ANIM.deal]);
    expect(plan.manualConsumed).toBe(1);
  });

  it("手動ドローの保留が増分より多くても消費は増分までに抑える", () => {
    const plan = planHandDrawFlights({
      addedIds: ["c8"],
      handIds: ["c0", "c8"],
      manualPending: 3,
      reducedMotion: false,
    });
    expect(plan.flights).toEqual([]);
    expect(plan.manualConsumed).toBe(1);
  });

  it("増分が無ければ飛翔も即時表示も0件", () => {
    const plan = planHandDrawFlights({
      addedIds: [],
      handIds: ["c1", "c2"],
      manualPending: 0,
      reducedMotion: false,
    });
    expect(plan).toEqual({ flights: [], instant: [], manualConsumed: 0 });
  });

  it("reduced-motion では飛翔を積まず即時表示にする", () => {
    const plan = planHandDrawFlights({
      addedIds: ["c7", "c8"],
      handIds: ["c1", "c7", "c8"],
      manualPending: 0,
      reducedMotion: true,
    });
    expect(plan.flights).toEqual([]);
    expect(plan.instant).toEqual(["c7", "c8"]);
  });

  it("同時上限を超えた分は飛ばさず即時表示へ回す", () => {
    const addedIds = ["a", "b", "c", "d", "e", "f", "g"];
    const plan = planHandDrawFlights({
      addedIds,
      handIds: addedIds,
      manualPending: 0,
      reducedMotion: false,
    });
    expect(MAX_DRAW_FLIGHTS).toBe(6);
    expect(plan.flights).toHaveLength(6);
    expect(plan.flights.at(-1)?.delay).toBe(5 * ANIM.deal);
    expect(plan.instant).toEqual(["g"]);
  });

  it("既に飛んでいる枚数を上限から差し引く", () => {
    const plan = planHandDrawFlights({
      addedIds: ["a", "b", "c"],
      handIds: ["a", "b", "c"],
      manualPending: 0,
      reducedMotion: false,
      inFlight: 5,
    });
    expect(plan.flights.map((f) => f.id)).toEqual(["a"]);
    expect(plan.instant).toEqual(["b", "c"]);
  });

  it("手札に無い id でも index 0 に落として壊れない", () => {
    const plan = planHandDrawFlights({
      addedIds: ["x"],
      handIds: [],
      manualPending: 0,
      reducedMotion: false,
    });
    expect(plan.flights[0].index).toBe(0);
  });
});

describe("能力起点のドロー: 相手席の飛翔", () => {
  it("相手の手札が増えた枚数だけ積む（増えない人・減った人は出さない）", () => {
    const prev = { p1: 5, p2: 5, p3: 5 };
    expect(detectHandIncreases(prev, { p1: 7, p2: 5, p3: 4 })).toEqual([
      { playerId: "p1", added: 2 },
    ]);
  });

  it("初回（前回値が無い）は増加として扱わない", () => {
    expect(detectHandIncreases({}, { p1: 7, p2: 7 })).toEqual([]);
    expect(detectHandIncreases({ p1: 5 }, { p1: 5, p2: 7 })).toEqual([]);
  });

  it("2人×2枚はラウンドロビンで70msずつずらす", () => {
    const plan = planOpponentDrawFlights({
      increases: [
        { playerId: "p1", added: 2 },
        { playerId: "p2", added: 2 },
      ],
      reducedMotion: false,
    });
    expect(plan.flights).toEqual([
      { playerId: "p1", delay: 0 },
      { playerId: "p2", delay: ANIM.deal },
      { playerId: "p1", delay: 2 * ANIM.deal },
      { playerId: "p2", delay: 3 * ANIM.deal },
    ]);
    expect(plan.skipped).toBe(0);
  });

  it("枚数が違っても各自の枚数を超えて積まない", () => {
    const plan = planOpponentDrawFlights({
      increases: [
        { playerId: "p1", added: 1 },
        { playerId: "p2", added: 3 },
      ],
      reducedMotion: false,
    });
    expect(plan.flights.map((f) => f.playerId)).toEqual(["p1", "p2", "p2", "p2"]);
  });

  it("上限を超えた分は省略し、件数を skipped で返す", () => {
    const plan = planOpponentDrawFlights({
      increases: [{ playerId: "p1", added: 9 }],
      reducedMotion: false,
    });
    expect(plan.flights).toHaveLength(MAX_DRAW_FLIGHTS);
    expect(plan.skipped).toBe(3);
  });

  it("reduced-motion では1枚も積まない", () => {
    const plan = planOpponentDrawFlights({
      increases: [{ playerId: "p1", added: 2 }],
      reducedMotion: true,
    });
    expect(plan.flights).toEqual([]);
    expect(plan.skipped).toBe(2);
  });

  it("増加が0件なら飛翔0件", () => {
    expect(planOpponentDrawFlights({ increases: [], reducedMotion: false })).toEqual({
      flights: [],
      skipped: 0,
    });
  });
});
