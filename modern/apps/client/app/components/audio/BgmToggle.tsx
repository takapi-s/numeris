import { useAudioSettings } from "../../audio/AudioProvider";

/** ヘッダーの BGM トグル。ロビー・ルーム・ゲームで同じ見た目を使う。 */
export function BgmToggle() {
  const { settings, toggleBgm } = useAudioSettings();
  const on = settings.bgm > 0;
  return (
    <button
      type="button"
      onClick={toggleBgm}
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
