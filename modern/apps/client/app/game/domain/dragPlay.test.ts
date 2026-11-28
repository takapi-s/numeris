import { describe, expect, it } from "vitest";
import { DROP_THRESHOLD, dropTargetFor, isOverDropZone } from "./dragPlay";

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
