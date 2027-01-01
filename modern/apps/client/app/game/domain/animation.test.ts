import { describe, expect, it } from "vitest";
import {
  ANIM,
  dealTotalMs,
  dealtCountAt,
  dealtLandingCountAt,
  drawDuration,
  drawFlight,
  durationFor,
  flyCard,
  handSlotStageRect,
  motionPreference,
  playDuration,
  revealDelayMs,
  startSequenceMs,
} from "./animation";

describe("animation timings", () => {
  it("reduced-motion では時間0（即時）", () => {
    expect(durationFor(ANIM.draw, motionPreference(true))).toBe(0);
    expect(durationFor(ANIM.play, motionPreference(true))).toBe(0);
    expect(durationFor(ANIM.flip, motionPreference(true))).toBe(0);
    expect(drawDuration(motionPreference(true))).toBe(0);
  });

  it("通常時は定義値", () => {
    expect(durationFor(ANIM.draw, motionPreference(false))).toBe(200);
    expect(durationFor(ANIM.play, motionPreference(false))).toBe(240);
    expect(durationFor(ANIM.flip, motionPreference(false))).toBe(320);
    expect(drawDuration(motionPreference(false))).toBe(200);
  });

  it("開始演出は1.5秒以内・上限2秒以内", () => {
    expect(startSequenceMs(7, 2)).toBeLessThanOrEqual(ANIM.startTarget);
    expect(startSequenceMs(7, 5)).toBeLessThanOrEqual(ANIM.startTarget);
    expect(startSequenceMs(7, 2)).toBeLessThanOrEqual(ANIM.startTotal);
  });

  it("配布間隔は60〜80ms", () => {
    expect(ANIM.deal).toBeGreaterThanOrEqual(60);
    expect(ANIM.deal).toBeLessThanOrEqual(80);
  });
});

describe("配布の枚数推移", () => {
  it("70ms 刻みで 0 → 1 → … → 7", () => {
    const total = 7;
    const samples = Array.from({ length: 8 }, (_, i) => dealtCountAt(i * ANIM.deal, total));
    expect(samples).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  });

  it("間の時刻でも増えすぎない（0,1,1,2 の並び）", () => {
    const total = 7;
    const times = [0, 40, 70, 110, 140, 200];
    expect(times.map((t) => dealtCountAt(t, total))).toEqual([0, 0, 1, 1, 2, 2]);
  });

  it("配り終わったら枚数は total で止まる", () => {
    expect(dealtCountAt(5000, 7)).toBe(7);
    expect(dealtCountAt(70, 0)).toBe(0);
  });

  it("表返しは配り終わりから40msずつ遅れ、最後の1枚も総時間内に終わる", () => {
    expect(revealDelayMs(7, 0)).toBe(490);
    expect(revealDelayMs(7, 6)).toBe(490 + 6 * 40);
    expect(revealDelayMs(7, 6) + ANIM.dealFlip).toBe(startSequenceMs(7));
    expect(startSequenceMs(7)).toBeLessThanOrEqual(1500);
  });
});

describe("引くアニメの軌道", () => {
  const deck = { x: 600, y: 300, width: 84, height: 120 };
  const slot = { x: 300, y: 700, width: 102, height: 146 };

  it("translate と rotate だけで、山札→手札の中心差分を終点に置く", () => {
    const frames = drawFlight(deck, slot);
    expect(frames).toHaveLength(3);
    expect(frames[0].transform).toBe("translate(0px, 0px) rotate(0deg) scale(1)");
    // 中心差分: (351-642, 773-360) = (-291, 413)
    expect(frames[2].transform).toBe("translate(-291px, 413px) rotate(0deg) scale(1.214)");
  });

  it("着地点は手札スロットの中心・大きさに一致する", () => {
    const end = drawFlight(deck, slot)[2].transform;
    const [, x, y] = end.match(/translate\((-?[\d.]+)px, (-?[\d.]+)px\)/) as RegExpMatchArray;
    const scale = Number((end.match(/scale\(([\d.]+)\)/) as RegExpMatchArray)[1]);
    const fromCx = deck.x + deck.width / 2;
    const fromCy = deck.y + deck.height / 2;
    expect(fromCx + Number(x)).toBeCloseTo(slot.x + slot.width / 2, 5);
    expect(fromCy + Number(y)).toBeCloseTo(slot.y + slot.height / 2, 5);
    expect(deck.width * scale).toBeCloseTo(slot.width, 0);
    expect(deck.height * scale).toBeCloseTo(slot.height, 0);
  });

  it("中点は弧のぶん上に持ち上がり、8deg の半分まで傾く", () => {
    const mid = drawFlight(deck, slot)[1];
    expect(mid.offset).toBe(0.45);
    expect(mid.transform).toContain("rotate(4deg)");
    // dy/2 - lift = (413/2) - 46 = 160.5
    expect(mid.transform).toContain("translate(-145.5px, 160.5px)");
  });

  it("山札と手札が同じ大きさなら scale は1のまま", () => {
    const frames = drawFlight(deck, { ...slot, width: 84 });
    expect(frames[2].transform).toContain("scale(1)");
  });

  it("幅0の山札でも壊れない（0除算しない）", () => {
    const frames = drawFlight({ ...deck, width: 0 }, slot);
    expect(frames[2].transform).toContain("scale(1)");
  });
});

describe("配布（ドローと同じ飛翔を1枚ずつ）", () => {
  it("配布の総時間は1.5秒以内（7枚×70ms＋飛翔200ms）", () => {
    expect(dealTotalMs(7)).toBe(7 * ANIM.deal + ANIM.draw);
    expect(dealTotalMs(7)).toBe(690);
    expect(dealTotalMs(7)).toBeLessThanOrEqual(ANIM.startTarget);
    expect(dealTotalMs(5)).toBeLessThanOrEqual(ANIM.startTarget);
    expect(dealTotalMs(0)).toBe(0);
  });

  it("着地した枚数は発車の200ms後から増える", () => {
    expect(dealtLandingCountAt(0, 7)).toBe(0);
    expect(dealtLandingCountAt(199, 7)).toBe(0);
    expect(dealtLandingCountAt(200, 7)).toBe(1);
    expect(dealtLandingCountAt(269, 7)).toBe(1);
    expect(dealtLandingCountAt(270, 7)).toBe(2);
    expect(dealtLandingCountAt(690, 7)).toBe(7);
    expect(dealtLandingCountAt(5000, 7)).toBe(7);
  });

  it("配布先は手札パネル中央のスロット（top 46 / 102×146）", () => {
    // 7枚: 幅 618。左端 (1344-618)/2 = 363。
    expect(handSlotStageRect(0, 7)).toEqual({ x: 363, y: 46, width: 102, height: 146 });
    expect(handSlotStageRect(3, 7)).toEqual({ x: 363 + 3 * 86, y: 46, width: 102, height: 146 });
    expect(handSlotStageRect(6, 7).x).toBe(363 + 6 * 86);
    const groupCenter = handSlotStageRect(0, 7).x + (6 * 86 + 102) / 2;
    expect(groupCenter).toBe(1344 / 2);
  });

  it("配布の飛翔は山札の中心から各スロットの中心へ、scale で実寸に合わせる", () => {
    const deck = { x: 541, y: 224, width: 84, height: 120 };
    const slot = handSlotStageRect(2, 7);
    const end = flyCard({ from: deck, to: slot, rotate: ANIM.drawRotate, arc: ANIM.drawArc })[2]
      .transform;
    const [, x, y] = end.match(/translate\((-?[\d.]+)px, (-?[\d.]+)px\)/) as RegExpMatchArray;
    const scale = Number((end.match(/scale\(([\d.]+)\)/) as RegExpMatchArray)[1]);
    expect(deck.x + deck.width / 2 + Number(x)).toBeCloseTo(slot.x + slot.width / 2, 5);
    expect(deck.y + deck.height / 2 + Number(y)).toBeCloseTo(slot.y + slot.height / 2, 5);
    expect(deck.width * scale).toBeCloseTo(slot.width, 0);
  });
});

describe("出札（手札→場 / 相手席→場）", () => {
  it("出札は240ms・傾き8〜10度", () => {
    expect(playDuration(motionPreference(false))).toBe(240);
    expect(playDuration(motionPreference(true))).toBe(0);
    expect(ANIM.playRotate).toBeGreaterThanOrEqual(8);
    expect(ANIM.playRotate).toBeLessThanOrEqual(10);
  });

  it("手札カード 102×146 → 捨て札 92×132 は中心を合わせて縮む", () => {
    const hand = { x: 363, y: 700, width: 102, height: 146 };
    const discard = { x: 709, y: 216, width: 92, height: 132 };
    const frames = flyCard({
      from: hand,
      to: discard,
      rotate: ANIM.playRotate,
      arc: ANIM.playArc,
    });
    expect(frames).toHaveLength(3);
    expect(frames[0].transform).toBe("translate(0px, 0px) rotate(0deg) scale(1)");
    // 中点は弧のぶん上へ（dy/2 - 44）上がり、傾きは半分。
    const dx = discard.x + discard.width / 2 - (hand.x + hand.width / 2);
    const dy = discard.y + discard.height / 2 - (hand.y + hand.height / 2);
    expect(frames[1].transform).toContain(`translate(${Math.round((dx / 2) * 100) / 100}px`);
    expect(frames[1].transform).toContain(`rotate(${ANIM.playRotate / 2}deg)`);
    const end = frames[2].transform;
    const [, x, y] = end.match(/translate\((-?[\d.]+)px, (-?[\d.]+)px\)/) as RegExpMatchArray;
    expect(hand.x + hand.width / 2 + Number(x)).toBeCloseTo(discard.x + discard.width / 2, 5);
    expect(hand.y + hand.height / 2 + Number(y)).toBeCloseTo(discard.y + discard.height / 2, 5);
    expect(end).toContain(`scale(${Math.round((92 / 102) * 1000) / 1000})`);
  });

  it("相手席の伏せ札（40×58）→ 捨て札は拡大しながら中心を合わせる", () => {
    const seat = { x: 538, y: 60, width: 40, height: 58 };
    const discard = { x: 661, y: 216, width: 92, height: 132 };
    const end = flyCard({ from: seat, to: discard, rotate: ANIM.playRotate, arc: ANIM.playArc })[2]
      .transform;
    const [, x, y] = end.match(/translate\((-?[\d.]+)px, (-?[\d.]+)px\)/) as RegExpMatchArray;
    expect(seat.x + seat.width / 2 + Number(x)).toBeCloseTo(discard.x + discard.width / 2, 5);
    expect(seat.y + seat.height / 2 + Number(y)).toBeCloseTo(discard.y + discard.height / 2, 5);
    const scale = Number((end.match(/scale\(([\d.]+)\)/) as RegExpMatchArray)[1]);
    expect(scale).toBeCloseTo(92 / 40, 2);
  });

  it("幅0の起点でも壊れない", () => {
    const frames = flyCard({
      from: { x: 0, y: 0, width: 0, height: 0 },
      to: { x: 10, y: 10, width: 92, height: 132 },
    });
    expect(frames[2].transform).toContain("scale(1)");
  });
});
