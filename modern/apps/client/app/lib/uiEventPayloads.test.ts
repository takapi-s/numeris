import { describe, expect, it } from "vitest";
import { bgmTogglePayload } from "./uiEventPayloads";

describe("bgmTogglePayload", () => {
  it("オンから押したら enabled=false（押した後の状態を残す）", () => {
    expect(bgmTogglePayload(true)).toEqual({ enabled: false });
  });

  it("オフから押したら enabled=true", () => {
    expect(bgmTogglePayload(false)).toEqual({ enabled: true });
  });
});
