/**
 * ルームコード（6桁）。
 * Figma のデザインに合わせ、UUID ではなく読み上げやすい 6 桁コードを部屋の識別子にする。
 *
 * 文字集合は「見間違えやすい文字」を除いた 31 文字:
 *   数字 2-9（0 を除く）
 *   英大文字 A-Z のうち I / L / O を除く 23 文字
 * 0/O、1/I/L の混同を避けるため 0・1・I・L・O は使わない。
 * 31^6 = 887,503,681 通り。
 */
export const ROOM_CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
export const ROOM_CODE_LENGTH = 6;

const ROOM_CODE_PATTERN = new RegExp(`^[${ROOM_CODE_ALPHABET}]{${ROOM_CODE_LENGTH}}$`);
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 剰余の偏りを避けるため、この値以上のバイトは捨てる。 */
const REJECTION_LIMIT = 256 - (256 % ROOM_CODE_ALPHABET.length);

/** 6 桁のルームコードを生成する。 */
export function generateRoomCode(): string {
  let code = "";
  while (code.length < ROOM_CODE_LENGTH) {
    const bytes = new Uint8Array(ROOM_CODE_LENGTH * 2);
    crypto.getRandomValues(bytes);
    for (const byte of bytes) {
      if (byte >= REJECTION_LIMIT) continue;
      code += ROOM_CODE_ALPHABET[byte % ROOM_CODE_ALPHABET.length];
      if (code.length === ROOM_CODE_LENGTH) break;
    }
  }
  return code;
}

/** 6 桁コードとして妥当か。 */
export function isRoomCode(value: string): boolean {
  return ROOM_CODE_PATTERN.test(value);
}

/** 既存の UUID（public_id）か。UUID の URL も引き続き受け付ける。 */
export function isRoomIdUuid(value: string): boolean {
  return UUID_PATTERN.test(value);
}
