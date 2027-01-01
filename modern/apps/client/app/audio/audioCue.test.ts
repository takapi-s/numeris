import { describe, expect, it } from "vitest";
import { type GameAudioSnapshot, deriveAudioCues } from "./audioCue";

const ME = "player-me";
const THEM = "player-them";

function snap(over: Partial<GameAudioSnapshot> = {}): GameAudioSnapshot {
  return {
    selfPlayerId: ME,
    handCount: 7,
    deckCount: 40,
    discardPileId: "card-a",
    turnPlayerId: ME,
    isSelfTurn: true,
    winnerPlayerId: null,
    turnNumber: 1,
    lastEvent: "none",
    ...over,
  };
}

const ids = (cues: { id: string }[]) => cues.map((c) => c.id);

describe("deriveAudioCues", () => {
  it("prev が null なら deal のみ", () => {
    const cues = deriveAudioCues(null, snap({ handCount: 7 }));
    expect(ids(cues)).toEqual(["deal"]);
  });

  it("prev が null のときは勝者や場の変化があっても deal だけ", () => {
    const cues = deriveAudioCues(
      null,
      snap({ winnerPlayerId: ME, discardPileId: "card-z", lastEvent: "play" }),
    );
    expect(ids(cues)).toEqual(["deal"]);
  });

  it("同じ状態を 2 回渡すと空配列（冪等）", () => {
    const a = snap({ handCount: 6, discardPileId: "card-b", turnNumber: 2, lastEvent: "play" });
    expect(deriveAudioCues(a, a)).toEqual([]);
  });

  it("lastEvent が ability でも状態が同じなら鳴らない（冪等）", () => {
    const a = snap({ lastEvent: "ability" });
    expect(deriveAudioCues(a, a)).toEqual([]);
  });

  it("自分の手札が 1 枚増えたら draw 1 回", () => {
    const cues = deriveAudioCues(snap({ handCount: 7 }), snap({ handCount: 8 }));
    expect(ids(cues)).toEqual(["draw"]);
  });

  it("2 枚増えたら draw は増えた枚数だけ", () => {
    const cues = deriveAudioCues(snap({ handCount: 7 }), snap({ handCount: 9 }));
    expect(ids(cues)).toEqual(["draw", "draw"]);
  });

  it("手札が減った（出した）ときは draw を鳴らさない", () => {
    const cues = deriveAudioCues(snap({ handCount: 8 }), snap({ handCount: 7 }));
    expect(ids(cues)).toEqual([]);
  });

  it("相手の操作では鳴らない（自分の手札・場・手番が変わらない）", () => {
    // 相手が引いても自分の handCount は変わらない
    const cues = deriveAudioCues(snap({ turnPlayerId: THEM }), snap({ turnPlayerId: THEM }));
    expect(ids(cues)).toEqual([]);
  });

  it("捨て札の id が変わったら play", () => {
    const cues = deriveAudioCues(
      snap({ discardPileId: "card-a" }),
      snap({ discardPileId: "card-b", handCount: 6, lastEvent: "play" }),
    );
    expect(ids(cues)).toEqual(["play"]);
  });

  it("ability と play が同時なら ability のみ", () => {
    const cues = deriveAudioCues(
      snap({ discardPileId: "card-a" }),
      snap({ discardPileId: "card-b", handCount: 5, lastEvent: "ability" }),
    );
    expect(ids(cues)).toEqual(["ability"]);
  });

  it("場が変わらず手番だけ進んでも ability は鳴る", () => {
    const cues = deriveAudioCues(
      snap({ turnNumber: 3 }),
      snap({ turnNumber: 4, lastEvent: "ability" }),
    );
    expect(ids(cues)).toEqual(["ability"]);
  });

  it("自分が勝者なら win を 1 回だけ", () => {
    const cues = deriveAudioCues(
      snap(),
      snap({ winnerPlayerId: ME, handCount: 0, discardPileId: "card-win", lastEvent: "play" }),
    );
    expect(ids(cues)).toEqual(["play", "win"]);

    // 勝者が変わらない限り再発火しない
    const settled = snap({ winnerPlayerId: ME, handCount: 0 });
    expect(deriveAudioCues(settled, settled)).toEqual([]);
  });

  it("相手が勝者なら lose", () => {
    const cues = deriveAudioCues(snap(), snap({ winnerPlayerId: THEM, lastEvent: "play" }));
    expect(ids(cues)).toContain("lose");
    expect(ids(cues)).not.toContain("win");
  });

  it("不正操作は引数の error でのみ鳴る", () => {
    const state = snap();
    expect(ids(deriveAudioCues(state, state, { error: true }))).toEqual(["error"]);
    expect(deriveAudioCues(state, state, { error: false })).toEqual([]);
  });

  it("手札 0 枚の境界では draw を鳴らさない", () => {
    const cues = deriveAudioCues(
      snap({ handCount: 0 }),
      snap({ handCount: 0, discardPileId: "card-b", lastEvent: "play" }),
    );
    expect(ids(cues)).toEqual(["play"]);
  });

  it("山札 0 枚で捨て札を再シャッフルしても play だけ（error にしない）", () => {
    const cues = deriveAudioCues(
      snap({ deckCount: 0, discardPileId: "card-a" }),
      snap({ deckCount: 12, discardPileId: "card-a", lastEvent: "play" }),
    );
    expect(ids(cues)).toEqual([]);
  });

  it("同時上がり（引き分け）では win も lose も鳴らない", () => {
    const cues = deriveAudioCues(snap(), snap({ winnerPlayerId: null, handCount: 0 }));
    expect(ids(cues)).toEqual([]);
  });

  it("at は配列内で昇順", () => {
    const cues = deriveAudioCues(
      snap({ handCount: 5 }),
      snap({
        handCount: 8,
        discardPileId: "card-b",
        winnerPlayerId: ME,
        lastEvent: "ability",
      }),
    );
    const at = cues.map((c) => c.at);
    expect(at).toEqual([...at].sort((x, y) => x - y));
    expect(new Set(at).size).toBe(at.length);
    expect(ids(cues)).toEqual(["ability", "draw", "draw", "draw", "win"]);
  });
});
