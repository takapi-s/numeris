import { redirect } from "react-router";
import { type SessionEnv, expiredSessionCookie, getSession } from "../lib/session.server";
import type { PlayerRepository } from "./repositories/PlayerRepository";

type SessionPlayer = {
  playerId: string;
  displayName: string;
  /** 通算勝利数（ゲーム画面の「通算 勝利 N」用）。 */
  wins: number;
};

/** セッションの参照先が消えていたときに戻す先。 */
const SESSION_RESET_PATH = "/player/setup?reset=1";

export class PlayerService {
  constructor(
    private readonly players: PlayerRepository,
    private readonly env: SessionEnv,
  ) {}

  /**
   * セッション Cookie → プレイヤーの共通解決。
   *
   * - セッション無し: null（呼び出し側が未ログインとして扱う）
   * - セッション有り・行あり: プレイヤー（表示名は DB を正とする）
   * - セッション有り・行なし: 例外にせず Cookie を破棄して `/player/setup?reset=1` へ
   *
   * 行が消えたセッションで DB を触ると FK 違反で 500 になるため、
   * プレイヤーを引く箇所は必ずこの関数を経由させる。
   */
  async resolvePlayer(request: Request): Promise<SessionPlayer | null> {
    const session = await getSession(request, this.env);
    const playerId = session.get("playerId");
    if (!playerId) return null;

    const player = await this.players.getPlayerById(playerId);
    if (!player) {
      throw await this.expireSession(session);
    }
    return {
      playerId: String(player.id),
      displayName: player.displayName,
      wins: player.wins ?? 0,
    };
  }

  async requirePlayer(request: Request): Promise<SessionPlayer> {
    const me = await this.resolvePlayer(request);
    if (!me) {
      throw redirect("/player/setup");
    }
    return me;
  }

  /** 参照先を失った Cookie を消し（Max-Age=0）、復帰できる画面へ送る。 */
  private async expireSession(session: Awaited<ReturnType<typeof getSession>>) {
    return redirect(SESSION_RESET_PATH, {
      headers: { "Set-Cookie": await expiredSessionCookie(session, this.env) },
    });
  }
}
