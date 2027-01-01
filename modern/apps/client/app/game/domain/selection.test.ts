import { describe, expect, it } from "vitest";
import {
  NO_PENDING_SELECTION,
  type PendingSelection,
  escapeSelection,
  hasPendingSelection,
  releaseStaleSelection,
} from "./selection";

const selection = (p: Partial<PendingSelection>): PendingSelection => ({
  ...NO_PENDING_SELECTION,
  ...p,
});

describe("hasPendingSelection", () => {
  it("3つのどれかが残っていれば待ち状態", () => {
    expect(hasPendingSelection(NO_PENDING_SELECTION)).toBe(false);
    expect(hasPendingSelection(selection({ selectedCardId: "a" }))).toBe(true);
    expect(hasPendingSelection(selection({ targetCardId: "b" }))).toBe(true);
    expect(hasPendingSelection(selection({ targetPlayerId: "p2" }))).toBe(true);
  });
});

describe("releaseStaleSelection", () => {
  const handIds = ["a", "b", "c"];

  it("待ち状態でなければ何もしない", () => {
    expect(
      releaseStaleSelection({ selection: NO_PENDING_SELECTION, isViewerTurn: true, handIds }),
    ).toEqual(NO_PENDING_SELECTION);
  });

  it("自分の手番のあいだ、手札にあるカードの選択は残す", () => {
    const sel = selection({ selectedCardId: "a", targetCardId: "b" });
    expect(releaseStaleSelection({ selection: sel, isViewerTurn: true, handIds })).toEqual(sel);
  });

  // パス・出札で手番が移ったあと、対象選択の待ち状態が残って
  // 以後のカード操作（クリックが対象選択になる）を塞ぐのを防ぐ。
  it("相手の手番になったら待ち状態を解除する", () => {
    const sel = selection({ selectedCardId: "a", targetCardId: "b" });
    expect(releaseStaleSelection({ selection: sel, isViewerTurn: false, handIds })).toEqual(
      NO_PENDING_SELECTION,
    );
  });

  it("選んだカードが手札から消えたら解除する", () => {
    const sel = selection({ selectedCardId: "gone" });
    expect(releaseStaleSelection({ selection: sel, isViewerTurn: true, handIds })).toEqual(
      NO_PENDING_SELECTION,
    );
  });

  it("対象に選んだカードだけが消えたら対象だけ解除する", () => {
    const sel = selection({ selectedCardId: "a", targetCardId: "gone" });
    expect(releaseStaleSelection({ selection: sel, isViewerTurn: true, handIds })).toEqual(
      selection({ selectedCardId: "a" }),
    );
  });

  it("カード未選択なら対象プレイヤーも残さない", () => {
    const sel = selection({ targetPlayerId: "p2" });
    expect(releaseStaleSelection({ selection: sel, isViewerTurn: true, handIds })).toEqual(
      NO_PENDING_SELECTION,
    );
  });
});

describe("escapeSelection", () => {
  it("対象カード → 対象プレイヤー → カードの順に1段ずつ戻る", () => {
    const sel = selection({ selectedCardId: "a", targetPlayerId: "p2", targetCardId: "b" });
    const afterCard = escapeSelection(sel);
    expect(afterCard).toEqual(selection({ selectedCardId: "a", targetPlayerId: "p2" }));

    const afterPlayer = escapeSelection(afterCard);
    expect(afterPlayer).toEqual(selection({ selectedCardId: "a" }));

    const afterAll = escapeSelection(afterPlayer);
    expect(afterAll).toEqual(NO_PENDING_SELECTION);
    // 空の状態で押しても壊れない
    expect(escapeSelection(afterAll)).toEqual(NO_PENDING_SELECTION);
  });
});
