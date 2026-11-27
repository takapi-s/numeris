import { describe, expect, it } from "vitest";
import {
  ROOM_CODE_ALPHABET,
  ROOM_CODE_LENGTH,
  generateRoomCode,
  isRoomCode,
  isRoomIdUuid,
} from "./roomCode";

describe("roomCode", () => {
  it("文字集合は見間違えやすい文字を含まない", () => {
    expect(ROOM_CODE_ALPHABET).not.toMatch(/[01ILO]/);
    expect(ROOM_CODE_ALPHABET).toHaveLength(31);
  });

  it("6 桁で許可文字だけを使う", () => {
    for (let i = 0; i < 200; i += 1) {
      const code = generateRoomCode();
      expect(code).toHaveLength(ROOM_CODE_LENGTH);
      expect(code).toMatch(new RegExp(`^[${ROOM_CODE_ALPHABET}]{6}$`));
      expect(isRoomCode(code)).toBe(true);
    }
  });

  it("生成結果は十分にばらける", () => {
    const codes = new Set(Array.from({ length: 1000 }, () => generateRoomCode()));
    expect(codes.size).toBeGreaterThanOrEqual(995);
  });

  it("不正な形式は弾く", () => {
    expect(isRoomCode("4K7M29")).toBe(true);
    expect(isRoomCode("4k7m29")).toBe(false); // 小文字
    expect(isRoomCode("4K7M2")).toBe(false); // 5 桁
    expect(isRoomCode("4K7M290")).toBe(false); // 7 桁
    expect(isRoomCode("0K7M29")).toBe(false); // 0 は使わない
    expect(isRoomCode("1K7M29")).toBe(false); // 1 は使わない
    expect(isRoomCode("OK7M29")).toBe(false); // O は使わない
    expect(isRoomCode("LK7M29")).toBe(false); // L は使わない
    expect(isRoomCode("IK7M29")).toBe(false); // I は使わない
    expect(isRoomCode("4K7-29")).toBe(false); // 記号
  });

  it("UUID とコードを取り違えない", () => {
    const uuid = "61fdd9b7-9d5b-4eed-8940-7250e116482f";
    expect(isRoomIdUuid(uuid)).toBe(true);
    expect(isRoomCode(uuid)).toBe(false);

    const code = generateRoomCode();
    expect(isRoomCode(code)).toBe(true);
    expect(isRoomIdUuid(code)).toBe(false);
  });
});
