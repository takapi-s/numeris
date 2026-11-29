import { describe, expect, it } from "vitest";
import {
  ANIM,
  dealtCountAt,
  drawDuration,
  drawFlight,
  durationFor,
  motionPreference,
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
    expect(durationFor(ANIM.play, motionPreference(false))).toBe(260);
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
