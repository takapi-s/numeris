import { describe, expect, it } from "vitest";
import { ANIM, durationFor, motionPreference, startSequenceMs } from "./animation";

describe("animation timings", () => {
  it("reduced-motion では時間0（即時）", () => {
    expect(durationFor(ANIM.draw, motionPreference(true))).toBe(0);
    expect(durationFor(ANIM.play, motionPreference(true))).toBe(0);
    expect(durationFor(ANIM.flip, motionPreference(true))).toBe(0);
  });

  it("通常時は定義値", () => {
    expect(durationFor(ANIM.draw, motionPreference(false))).toBe(200);
    expect(durationFor(ANIM.play, motionPreference(false))).toBe(260);
    expect(durationFor(ANIM.flip, motionPreference(false))).toBe(320);
  });

  it("開始演出は2秒以内", () => {
    expect(startSequenceMs(7, 2)).toBeLessThanOrEqual(ANIM.startTotal);
    expect(startSequenceMs(7, 5)).toBeLessThanOrEqual(ANIM.startTotal);
  });

  it("配布間隔は60〜80ms", () => {
    expect(ANIM.deal).toBeGreaterThanOrEqual(60);
    expect(ANIM.deal).toBeLessThanOrEqual(80);
  });
});
