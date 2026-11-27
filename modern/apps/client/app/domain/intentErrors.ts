/**
 * ゲーム操作のドメイン例外を、利用者に見せてよい 400 に変換する。
 * 想定外の例外は 500 のまま表に出したいので、既知のメッセージだけ変換して残りは再送出する。
 */
const INTENT_ERROR_MESSAGES: Record<string, string> = {
  "Cannot play this card": "そのカードは出せません。場の色か数字を合わせてください。",
  "Not your turn": "あなたの手番ではありません。",
  "Card not in hand": "そのカードは手札にありません。",
  "Turn order is empty": "ゲーム状態が壊れています（手番順が空です）。",
};

export function toIntentResponse(error: unknown): never {
  if (error instanceof Response) throw error;
  const message = error instanceof Error ? error.message : String(error);
  const clientMessage = INTENT_ERROR_MESSAGES[message];
  if (clientMessage) throw new Response(clientMessage, { status: 400 });
  throw error;
}
