import { describe, expect, it } from "vitest";
import type { AbilityDefinition } from "../abilities/AbilityTypes";
import type { GameCard, GameState } from "./GameState";
import {
  cardFaceLabel,
  colorLabel,
  describeHand,
  handHintLine,
  isCardPlayable,
  playableCondition,
  playableHint,
  turnGuide,
} from "./handView";

function card(
  id: string,
  color: "red" | "green" | "blue",
  number: number,
  abilityName?: string,
): GameCard {
  return { id, color, number, abilityName: abilityName ?? null };
}

const abilities: AbilityDefinition[] = [
  { name: "reaper", title: "死神", canPlayRule: { type: "never" } },
  { name: "rainbow", title: "虹", traitEffects: [{ type: "canPlayOverride", value: "always" }] },
  { name: "discard", title: "ごみ捨て", onPlayEffects: [{ type: "discardOwnCard" }] },
  { name: "giveCard", title: "プレゼント", onPlayEffects: [{ type: "giveCardToTarget" }] },
];

const byName = new Map(abilities.map((a) => [a.name, a]));

describe("isCardPlayable", () => {
  const top = card("top", "red", 5);

  it("色か数字が一致すれば出せる", () => {
    expect(isCardPlayable(card("a", "red", 1), top, null)).toBe(true);
    expect(isCardPlayable(card("b", "green", 5), top, null)).toBe(true);
  });

  it("一致しなければ出せない", () => {
    expect(isCardPlayable(card("c", "green", 9), top, null)).toBe(false);
  });

  it("場が空なら何でも出せる", () => {
    expect(isCardPlayable(card("d", "blue", 3), null, null)).toBe(true);
  });

  it("never は虹でも覆せない", () => {
    expect(isCardPlayable(card("e", "red", 5, "reaper"), top, byName.get("reaper") ?? null)).toBe(
      false,
    );
  });

  it("always は場に合わなくても出せる", () => {
    expect(
      isCardPlayable(card("f", "blue", 9, "rainbow"), top, byName.get("rainbow") ?? null),
    ).toBe(true);
  });
});

describe("describeHand", () => {
  function stateFor(hand: GameCard[]): GameState {
    return {
      players: [{ playerId: "p1", displayName: "ゆい" }],
      hands: { p1: hand },
      deck: [],
      discardPile: [card("top", "red", 5)],
      currentTurnPlayerId: "p1",
      turnNumber: 1,
      direction: 1,
      turnOrder: ["p1"],
      status: "playing",
      winnerPlayerId: null,
      drawReason: null,
      stalledTurns: 0,
      hasDrawnThisTurn: false,
    } as unknown as GameState;
  }

  it("出せるカードと出せないカードを分ける", () => {
    const views = describeHand(
      stateFor([card("a", "red", 1), card("b", "green", 9)]),
      "p1",
      byName,
    );
    expect(views.map((v) => v.playable)).toEqual([true, false]);
    expect(views[0]?.reason).toBeNull();
    expect(views[1]?.reason).toBe("赤でも5でもありません");
  });

  it("死神は理由つきで出せない", () => {
    const views = describeHand(stateFor([card("c", "red", 6, "reaper")]), "p1", byName);
    expect(views[0]?.playable).toBe(false);
    expect(views[0]?.reason).toBe("死神は出せません");
  });

  it("対象選択が必要な効果を示す", () => {
    const views = describeHand(
      stateFor([card("d", "red", 7, "discard"), card("e", "red", 8, "giveCard")]),
      "p1",
      byName,
    );
    expect(views[0]?.requirement).toBe("card");
    expect(views[1]?.requirement).toBe("playerThenCard");
    expect(views[1]?.targetHint).toContain("相手を選んで");
  });

  it("アビリティの日本語名を返す", () => {
    const views = describeHand(stateFor([card("f", "red", 9, "discard")]), "p1", byName);
    expect(views[0]?.abilityTitle).toBe("ごみ捨て");
  });

  // prism で虹に変えたカードは abilityName が rainbow になり、色・数字は元のまま。
  // 場（赤5）に合わない緑9でも、rainbow の trait で出せることを画面側でも固定する。
  it("prism で虹に変えたカードは場に合わなくても出せて、対象選択も要らない", () => {
    const views = describeHand(stateFor([card("g", "green", 9, "rainbow")]), "p1", byName);
    expect(views[0]?.playable).toBe(true);
    expect(views[0]?.requirement).toBeNull();
    expect(views[0]?.reason).toBeNull();
    expect(views[0]?.abilityTitle).toBe("虹");
  });

  it("手札が無ければ空", () => {
    expect(describeHand(stateFor([]), "p1", byName)).toEqual([]);
  });
});

describe("playableHint", () => {
  it("場の色と数字を日本語で案内する", () => {
    expect(playableHint(card("top", "red", 4))).toBe("赤、または4を出せます");
    expect(playableHint(card("top", "blue", 0))).toBe("青、または0を出せます");
  });

  it("場が空なら何でも出せると案内する", () => {
    expect(playableHint(null)).toBe("場にカードがありません。どのカードでも出せます");
  });
});

describe("colorLabel", () => {
  it("色コードを日本語名にする（赤・緑・青）", () => {
    expect(colorLabel("red")).toBe("赤");
    expect(colorLabel("green")).toBe("緑");
    expect(colorLabel("blue")).toBe("青");
    expect(colorLabel("yellow")).toBe("黄");
  });

  it("未知の色コードはそのまま返す（表示が消えない）", () => {
    expect(colorLabel("purple")).toBe("purple");
  });
});

describe("cardFaceLabel", () => {
  it("色名と数字を並べた表記にする", () => {
    expect(cardFaceLabel(card("a", "blue", 4))).toBe("青 4");
    expect(cardFaceLabel(card("b", "green", 0))).toBe("緑 0");
  });
});

describe("playableCondition / turnGuide", () => {
  it("場の色か数字を条件として並べる", () => {
    expect(playableCondition(card("top", "blue", 4))).toBe("青か4");
    expect(turnGuide(card("top", "blue", 4))).toBe("あなたの手番｜青か4を出せます");
  });

  it("場が無いときはどのカードでも出せると案内する", () => {
    expect(playableCondition(null)).toBe("どのカードでも");
    expect(turnGuide(null)).toBe("あなたの手番｜どのカードでも出せます");
  });
});

describe("handHintLine", () => {
  const top = card("top", "blue", 4);

  it("自分の手番では手番と条件をまとめて出す", () => {
    expect(handHintLine({ isViewerTurn: true, isOver: false, top, selectedCard: null })).toBe(
      "あなたの手番｜青か4を出せます",
    );
  });

  it("相手の手番・対戦終了後は何も出さない", () => {
    expect(
      handHintLine({ isViewerTurn: false, isOver: false, top, selectedCard: null }),
    ).toBeNull();
    expect(handHintLine({ isViewerTurn: true, isOver: true, top, selectedCard: null })).toBeNull();
  });

  it("カード選択中は選んだカードを示す", () => {
    expect(
      handHintLine({
        isViewerTurn: true,
        isOver: false,
        top,
        selectedCard: card("sel", "blue", 9),
      }),
    ).toBe("選んだカード：青 9（Esc で解除）");
  });
});
