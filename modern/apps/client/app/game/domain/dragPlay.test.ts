import { describe, expect, it } from "vitest";
import {
  DRAG_START_THRESHOLD,
  DROP_THRESHOLD,
  dropTargetFor,
  isDragStarted,
  isOverDropZone,
} from "./dragPlay";

describe("isDragStarted", () => {
  it("しきい値未満はクリック扱い、以上はドラッグ扱い", () => {
    expect(isDragStarted(0)).toBe(false);
    expect(isDragStarted(DRAG_START_THRESHOLD - 1)).toBe(false);
    expect(isDragStarted(DRAG_START_THRESHOLD)).toBe(true);
    expect(isDragStarted(200)).toBe(true);
  });

  it("下方向の移動もドラッグとして扱う（絶対値で判定する）", () => {
    expect(isDragStarted(-DRAG_START_THRESHOLD)).toBe(true);
  });
});

describe("dropTargetFor", () => {
  it("120px 未満は戻す", () => {
    expect(dropTargetFor(0, true)).toBe("cancel");
    expect(dropTargetFor(119, true)).toBe("cancel");
  });

  it("120px 以上かつ出せるカードは出す", () => {
    expect(dropTargetFor(DROP_THRESHOLD, true)).toBe("play");
    expect(dropTargetFor(300, true)).toBe("play");
  });

  it("出せないカードは常に戻す", () => {
    expect(dropTargetFor(0, false)).toBe("cancel");
    expect(dropTargetFor(300, false)).toBe("cancel");
  });

  it("ドロップゾーンの強調は play 判定と同じ", () => {
    expect(isOverDropZone(119, true)).toBe(false);
    expect(isOverDropZone(120, true)).toBe(true);
    expect(isOverDropZone(500, false)).toBe(false);
  });
});
