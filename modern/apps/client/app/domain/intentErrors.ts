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

/**
 * アビリティの対象指定に関するエラー。
 * エンジン側がすでに利用者向けの日本語で投げるので、そのまま 400 にする。
 */
const TARGET_ERROR_MESSAGES = new Set<string>([
  "捨てるカードを選んでください。",
  "渡す相手とカードを選んでください。",
  "自分には渡せません。",
  "渡す相手が見つかりません。",
  "変えるカードを選んでください。",
  "このターンはもう引けません。",
  "まず山札から引いてください。",
  "そのカードは手札にありません。",
]);

export function toIntentResponse(error: unknown): never {
  if (error instanceof Response) throw error;
  const message = error instanceof Error ? error.message : String(error);
  const clientMessage = INTENT_ERROR_MESSAGES[message];
  if (clientMessage) throw new Response(clientMessage, { status: 400 });
  if (TARGET_ERROR_MESSAGES.has(message)) throw new Response(message, { status: 400 });
  throw error;
}
