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
          ? "inline-flex h-[38px] w-[38px] items-center justify-center rounded-btn border border-table-accent bg-table-pill text-[15px] leading-none text-table-accent"
          : "inline-flex h-[38px] w-[38px] items-center justify-center rounded-btn border border-table-border text-[15px] leading-none text-table-ink-muted hover:bg-table-pill"
      }
    >
      ♪
    </button>
  );
}
