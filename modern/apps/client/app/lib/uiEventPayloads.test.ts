import { describe, expect, it } from "vitest";
import { bgmTogglePayload, leaveRoomPhase } from "./uiEventPayloads";

describe("leaveRoomPhase", () => {
  it("対戦中（playing）は in_game", () => {
    expect(leaveRoomPhase("playing")).toBe("in_game");
  });

  it("決着済み・引き分け・ゲーム未作成は waiting", () => {
    expect(leaveRoomPhase("finished")).toBe("waiting");
    expect(leaveRoomPhase("draw")).toBe("waiting");
    expect(leaveRoomPhase(null)).toBe("waiting");
    expect(leaveRoomPhase(undefined)).toBe("waiting");
  });
});

describe("bgmTogglePayload", () => {
  it("オンから押したら enabled=false（押した後の状態を残す）", () => {
    expect(bgmTogglePayload(true)).toEqual({ enabled: false });
  });

  it("オフから押したら enabled=true", () => {
    expect(bgmTogglePayload(false)).toEqual({ enabled: true });
  });
});
