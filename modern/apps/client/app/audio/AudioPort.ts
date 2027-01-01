/**
 * 再生の抽象。実装は `engine.ts`（Web Audio）、テストと SSR は
 * `createNullAudioPort()` を使う。
 */

import type { AudioCueID } from "./audioCue";
import type { AudioSettings } from "./audioSettings";

export type { AudioCueID };

export interface AudioPort {
  /** 初回のユーザー操作で呼ぶ。`AudioContext` を解錠する（1 回だけ実効）。 */
  unlock(): Promise<void>;
  /** 効果音。同じ音の同時再生を許可する。 */
  play(id: AudioCueID): void;
  /** BGM の開始 / 停止（停止はフェード）。 */
  setBgm(on: boolean): void;
  /** BGM を一時的に下げる（勝敗音などの間）。 */
  duck(durationMs: number): void;
  /** 音量を反映する（0..1）。 */
  setVolumes(settings: AudioSettings): void;
  /** 再生中のノードを止め、`AudioContext` を閉じる。 */
  dispose(): void;
}

/** 何もしない実装。SSR・テスト・音を無効にしたときに使う。 */
export function createNullAudioPort(): AudioPort {
  return {
    async unlock() {},
    play() {},
    setBgm() {},
    duck() {},
    setVolumes() {},
    dispose() {},
  };
}
