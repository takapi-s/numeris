import { describe, expect, it } from "vitest";
import { bgmTogglePayload, joinByCodePayload, leaveRoomPhase } from "./uiEventPayloads";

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

describe("joinByCodePayload", () => {
  it("成功時は reason を付けない", () => {
    expect(joinByCodePayload(true)).toEqual({ ok: true });
    expect(joinByCodePayload(true, "満員です")).toEqual({ ok: true });
  });

  it("失敗時はサーバーの文言をそのまま残す", () => {
    expect(joinByCodePayload(false, "そのコードのルームは見つかりません")).toEqual({
      ok: false,
      reason: "そのコードのルームは見つかりません",
    });
  });

  it("理由が空・空白でも失敗を落とさない", () => {
    expect(joinByCodePayload(false)).toEqual({ ok: false, reason: "unknown" });
    expect(joinByCodePayload(false, "   ")).toEqual({ ok: false, reason: "unknown" });
  });
});
