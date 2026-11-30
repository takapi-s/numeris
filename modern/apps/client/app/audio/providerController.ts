/**
 * BGM を「画面の外」で管理するためのコントローラ（React 非依存）。
 *
 * `setBgm` を呼ぶのはこのファイルの中だけ。画面遷移では呼ばれないので、
 * ロビー → ルーム → ゲームと移動しても曲は途切れない。
 */

import type { AudioPort } from "./AudioPort";
import type { AudioSettings } from "./audioSettings";

/** BGM を ON にしたときの音量（既定は 0 = オフ）。 */
export const BGM_ON_VOLUME = 0.5;

export type BgmTransition = "start" | "stop" | null;

/** `bgm` の 0 ⇄ 正 の境目だけを検出する。 */
export function bgmTransition(prevBgm: number, nextBgm: number): BgmTransition {
  if (prevBgm <= 0 && nextBgm > 0) return "start";
  if (prevBgm > 0 && nextBgm <= 0) return "stop";
  return null;
}

export type AudioProviderControllerInput = {
  port: AudioPort;
  initialSettings: AudioSettings;
  /** 設定を保存する（`localStorage`）。 */
  persist?: (settings: AudioSettings) => void;
};

export type AudioProviderController = {
  settings(): AudioSettings;
  /** 音量を反映し、BGM の開始/停止は境目だけ行う。 */
  applySettings(next: AudioSettings): AudioSettings;
  /** BGM を 0 ⇄ 0.5 で切り替えて保存する。 */
  toggleBgm(): AudioSettings;
  /** 初回のユーザー操作で呼ぶ。2 回目以降は何もしない。 */
  unlock(): Promise<void>;
  /** Provider のアンマウント時に 1 回だけ呼ぶ。 */
  dispose(): void;
};

export function createAudioProviderController(
  input: AudioProviderControllerInput,
): AudioProviderController {
  const port = input.port;
  let settings: AudioSettings = { ...input.initialSettings };
  // 実際に鳴っている BGM の音量。engine は無音で始まるので初期値は必ず 0。
  // 保存済み設定で bgm が正なら「最初の applySettings」で 0→正 の start になる。
  let bgmLevel = 0;
  let bgmOn = false;
  let unlocked: Promise<void> | null = null;
  let disposed = false;

  function applySettings(next: AudioSettings): AudioSettings {
    if (disposed) return { ...settings };
    const transition = bgmTransition(bgmLevel, next.bgm);
    settings = { ...next };
    port.setVolumes(settings);
    if (transition === "start") {
      bgmOn = true;
      bgmLevel = next.bgm;
      port.setBgm(true);
    } else if (transition === "stop") {
      bgmOn = false;
      bgmLevel = 0;
      port.setBgm(false);
    } else if (bgmOn) {
      bgmLevel = next.bgm;
    }
    return { ...settings };
  }

  function toggleBgm(): AudioSettings {
    const next: AudioSettings = { ...settings, bgm: settings.bgm > 0 ? 0 : BGM_ON_VOLUME };
    const applied = applySettings(next);
    input.persist?.(applied);
    return applied;
  }

  function unlock(): Promise<void> {
    if (disposed) return Promise.resolve();
    if (unlocked) return unlocked;
    unlocked = (async () => {
      await port.unlock();
      // 保存済みの設定で BGM が ON なら、解錠後に開始する。
      if (!bgmOn && settings.bgm > 0) {
        bgmOn = true;
        bgmLevel = settings.bgm;
        port.setBgm(true);
      }
    })();
    return unlocked;
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    bgmOn = false;
    bgmLevel = 0;
    port.dispose();
  }

  return {
    settings: () => ({ ...settings }),
    applySettings,
    toggleBgm,
    unlock,
    dispose,
  };
}
