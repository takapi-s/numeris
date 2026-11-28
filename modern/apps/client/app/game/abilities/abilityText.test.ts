import { describe, expect, it } from "vitest";
import {
  ABILITY_GROUPS,
  ABILITY_NOTES,
  ABILITY_TEXTS,
  abilityDescription,
  abilityTextList,
  abilityTitleOf,
} from "./abilityText";

/** docs/game-rules.md 4章の 22 種（表記も一致させる）。 */
const DOC_NAMES = [
  "normal",
  "skip",
  "draw",
  "reverse",
  "drawTwoAll",
  "opponentDraw",
  "rainbow",
  "forceTrade",
  "swap",
  "extraTurn",
  "chain",
  "discard",
  "giveCard",
  "copy",
  "lightning",
  "reaper",
  "curse",
  "refresh",
  "Uno",
  "perfect",
  "prism",
  "rebuild",
];

describe("abilityText", () => {
  it("22種すべてを過不足なく持つ", () => {
    expect(ABILITY_TEXTS).toHaveLength(22);
    expect([...ABILITY_TEXTS.map((t) => t.name)].sort()).toEqual([...DOC_NAMES].sort());
  });

  it("説明は1行・全角20文字以内", () => {
    for (const text of ABILITY_TEXTS) {
      expect(text.description.length).toBeLessThanOrEqual(20);
      expect(text.description).not.toContain("\n");
      expect(text.title.length).toBeGreaterThan(0);
    }
  });

  it("名前は重複しない", () => {
    expect(new Set(ABILITY_TEXTS.map((t) => t.name)).size).toBe(ABILITY_TEXTS.length);
  });

  it("normal は効果なし", () => {
    expect(abilityDescription("normal")).toBe("効果なし");
  });

  it("未知の名前では null", () => {
    expect(abilityDescription("unknown")).toBeNull();
    expect(abilityDescription(null)).toBeNull();
    expect(abilityTitleOf("unknown")).toBeNull();
  });

  it("名前から説明と日本語名を引ける", () => {
    expect(abilityDescription("reaper")).toBe("このカードは出せない");
    expect(abilityTitleOf("Uno")).toBe("ウノ!");
    expect(abilityTextList()).toHaveLength(22);
  });

  it("ルールパネルの4グループが22種を過不足なく1回ずつ持つ", () => {
    const grouped = ABILITY_GROUPS.flatMap((group) => [...group.names]);
    expect(grouped).toHaveLength(22);
    expect([...grouped].sort()).toEqual([...DOC_NAMES].sort());
    expect(ABILITY_GROUPS.map((group) => group.names.length)).toEqual([6, 6, 2, 8]);
  });

  it("注記は実在する効果名を指す", () => {
    for (const note of ABILITY_NOTES) {
      expect(DOC_NAMES).toContain(note.name);
      expect(note.note.length).toBeGreaterThan(0);
    }
  });
});
