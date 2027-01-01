import { useAudioSettings } from "../../audio/AudioProvider";
import { uiLogger } from "../../lib/uiLog";
import { bgmTogglePayload } from "../../lib/uiEventPayloads";

type BgmToggleProps = {
  /** 操作ログの screen（ui_events.screen）。 */
  screen: "lobby" | "room" | "game";
  /** 操作ログの room_id。ロビーは null。 */
  roomId?: number | null;
};

/** ヘッダーの BGM トグル。ロビー・ルーム・ゲームで同じ見た目を使う。 */
export function BgmToggle({ screen, roomId = null }: BgmToggleProps) {
  const { settings, toggleBgm } = useAudioSettings();
  const on = settings.bgm > 0;

  const handleToggle = () => {
    toggleBgm();
    // 「どちらへ倒したか」を残す（押した後の状態）。試合に紐づかないので game_id は null。
    uiLogger().log({
      screen,
      controlId: "toggle-bgm",
      actionId: uiLogger().newActionId(),
      roomId,
      gameId: null,
      payload: bgmTogglePayload(on),
    });
  };

  return (
    <button
      type="button"
      onClick={handleToggle}
      aria-label="BGM オン/オフ"
      aria-pressed={on}
      title={on ? "BGM オン" : "BGM オフ"}
      data-testid="bgm-toggle"
      className={
        on
          ? "inline-flex h-9 items-center justify-center px-1 text-[13px] font-medium text-table-ink underline decoration-table-accent underline-offset-4"
          : "inline-flex h-9 items-center justify-center px-1 text-[13px] font-medium text-table-ink-muted hover:text-table-ink"
      }
    >
      {on ? "音あり" : "音なし"}
    </button>
  );
}
