import { describe, expect, it } from "vitest";
import { makeInitialState } from "./Game";
import type { GameCard, GameState } from "./GameState";
import { applyPlayerLeave } from "./playerLeave";

const card = (id: string): GameCard => ({ id, color: "red", number: 1 });

const stateFor = (ids: string[]): GameState =>
  makeInitialState({
    players: ids.map((id) => ({ playerId: id, displayName: `Name-${id}` })),
    deck: Array.from({ length: 7 * ids.length + 1 }, (_, i) => card(`deal-${i}`)),
  });

describe("applyPlayerLeave", () => {
  it("2人対戦で1人が抜けたら、残った人の不戦勝で終了する", () => {
    const state = stateFor(["p1", "p2"]);
    const before = structuredClone(state);
    const handSize = state.hands.p1?.length ?? 0;
    const discardBefore = state.discardPile.length;

    const result = applyPlayerLeave(state, "p1");

    expect(result).not.toBeNull();
    const next = result!.state;
    expect(result!.didFinish).toBe(true);
    expect(result!.displayName).toBe("Name-p1");
    expect(next.status).toBe("finished");
    expect(next.winnerPlayerId).toBe("p2");
    expect(next.finishReason).toBe("player_left");
    expect(next.drawReason).toBeNull();
    expect(next.turnOrder).toEqual(["p2"]);
    expect(next.players.map((p) => p.playerId)).toEqual(["p2"]);
    expect(next.hands.p1).toBeUndefined();
    expect(next.lastLeft).toEqual({ playerId: "p1", displayName: "Name-p1" });
    // 手札は捨て札へ戻す（カードを消さない）。
    expect(next.discardPile.length).toBe(discardBefore + handSize);
    // 引き分けにしない。
    expect(next.drawReason).not.toBe("simultaneous");

    // 元の状態は変更しない。
    expect(state).toEqual(before);
  });

  it("3人以上では続行し、退出者が手番でなければ手番を動かさない", () => {
    const state = stateFor(["p1", "p2", "p3"]);
    state.currentTurnPlayerId = "p1";

    const result = applyPlayerLeave(state, "p2");

    const next = result!.state;
    expect(result!.didFinish).toBe(false);
    expect(next.status).toBe("playing");
    expect(next.turnOrder).toEqual(["p1", "p3"]);
    expect(next.players.map((p) => p.playerId)).toEqual(["p1", "p3"]);
    expect(next.currentTurnPlayerId).toBe("p1");
    expect(next.turnNumber).toBe(state.turnNumber);
    expect(next.hands.p2).toBeUndefined();
    expect(next.lastLeft).toEqual({ playerId: "p2", displayName: "Name-p2" });
  });

  it("退出者が現在の手番なら、次の人へ手番を渡す", () => {
    const state = stateFor(["p1", "p2", "p3"]);
    state.currentTurnPlayerId = "p2";
    state.hasDrawnThisTurn = true;

    const next = applyPlayerLeave(state, "p2")!.state;

    expect(next.currentTurnPlayerId).toBe("p3");
    expect(next.turnNumber).toBe(state.turnNumber + 1);
    // 手番が変わったので、そのターンの任意ドローは引き直せる。
    expect(next.hasDrawnThisTurn).toBe(false);
  });

  it("逆回りでは退出者の前の人へ手番を渡す", () => {
    const state = stateFor(["p1", "p2", "p3"]);
    state.direction = -1;
    state.currentTurnPlayerId = "p2";

    const next = applyPlayerLeave(state, "p2")!.state;

    expect(next.direction).toBe(-1);
    expect(next.currentTurnPlayerId).toBe("p1");
  });

  it("4人から1人抜けても続行し、残り2人から1人抜けたら終了する", () => {
    const four = stateFor(["p1", "p2", "p3", "p4"]);
    const afterFirst = applyPlayerLeave(four, "p1")!.state;
    expect(afterFirst.status).toBe("playing");
    expect(afterFirst.turnOrder).toEqual(["p2", "p3", "p4"]);
    // 退出者が手番だったので、次の人へ移る。
    expect(afterFirst.currentTurnPlayerId).toBe("p2");

    const afterSecond = applyPlayerLeave(afterFirst, "p3")!;
    expect(afterSecond.didFinish).toBe(false);
    expect(afterSecond.state.turnOrder).toEqual(["p2", "p4"]);

    const afterThird = applyPlayerLeave(afterSecond.state, "p2")!;
    expect(afterThird.didFinish).toBe(true);
    expect(afterThird.state.status).toBe("finished");
    expect(afterThird.state.winnerPlayerId).toBe("p4");
  });

  it("終了済みの対戦・参加していない人には何もしない", () => {
    const finished = stateFor(["p1", "p2"]);
    finished.status = "finished";
    finished.winnerPlayerId = "p2";

    expect(applyPlayerLeave(finished, "p1")).toBeNull();
    expect(applyPlayerLeave(stateFor(["p1", "p2"]), "p9")).toBeNull();
  });

  it("退出後にデッドロック判定の周回数を数え直す", () => {
    const state = stateFor(["p1", "p2", "p3"]);
    state.stalledTurns = 2;

    const next = applyPlayerLeave(state, "p3")!.state;

    expect(next.stalledTurns).toBe(0);
  });
});
