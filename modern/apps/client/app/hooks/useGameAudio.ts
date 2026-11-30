/**
 * ゲーム画面の音（BGM・効果音）を状態差分で鳴らすフック。
 *
 * - 鳴らす音の判定は `deriveAudioCues`（純粋関数）、再生は `AudioPort`（差し替え可能）
 * - React に依存する部分は「ref と effect の配線」だけにし、心臓部は
 *   `createGameAudioSession()` に切り出す（DOM 無しでも偽ポートで検証できる）
 * - `AudioContext` は初回のクリック / キー入力（`unlock`）で作る
 * - `snapshot.handCount` は自分の手札だけ。相手のドローでは鳴らない
 *
 * 設定（`settings`）は呼び出し側が持ち、変更は `onSettingsChange` で返す。
 */

import { useCallback, useEffect, useRef, useState } from "react";
import type { AudioPort } from "../audio/AudioPort";
import { type AudioCue, type GameAudioSnapshot, deriveAudioCues } from "../audio/audioCue";
import type { AudioSettings } from "../audio/audioSettings";
import { createAudioEngine } from "../audio/engine";

/** BGM を ON にしたときの音量（既定は 0 = オフ）。 */
export const BGM_ON_VOLUME = 0.5;

/** 勝敗音のあいだ BGM を下げておく時間。 */
export const WIN_DUCK_MS = 1200;

export type GameAudioSessionInput = {
  port: AudioPort;
  settings: AudioSettings;
  /** `toggleBgm()` で決まった設定を親へ返す。 */
  onSettingsChange?: (settings: AudioSettings) => void;
  /** false にすると鳴らさない（既定 true）。 */
  enabled?: boolean;
};

export type GameAudioSession = {
  port: AudioPort;
  /** スナップショットの差分を鳴らす。鳴らした cue を返す（鳴らなければ空配列）。 */
  update(snapshot: GameAudioSnapshot | null): AudioCue[];
  /** 音量を反映する。`bgm` の 0 ⇄ 正 の境目で `setBgm` を呼ぶ。 */
  applySettings(settings: AudioSettings): void;
  /** BGM を 0 ⇄ 0.5 で切り替え、新しい設定を返す。 */
  toggleBgm(): AudioSettings;
  /** 初回のユーザー操作で呼ぶ。2 回目以降は何もしない。 */
  unlock(): Promise<void>;
  setEnabled(enabled: boolean): void;
  dispose(): void;
  currentSettings(): AudioSettings;
};

/**
 * フックの心臓部。React を参照しないので node のテストでそのまま動く。
 */
export function createGameAudioSession(input: GameAudioSessionInput): GameAudioSession {
  const port = input.port;
  let settings: AudioSettings = { ...input.settings };
  let enabled = input.enabled ?? true;
  let prev: GameAudioSnapshot | null = null;
  let bgmOn = false;
  let unlocked = false;
  let disposed = false;

  function update(snapshot: GameAudioSnapshot | null): AudioCue[] {
    if (disposed || snapshot === null) return [];
    const before = prev;
    prev = snapshot;
    // 無効中も prev は進める（有効に戻したときに配布音を鳴らし直さない）。
    if (!enabled) return [];
    const cues = deriveAudioCues(before, snapshot);
    let ducked = false;
    for (const cue of cues) {
      port.play(cue.id);
      // 勝敗音は BGM を一時的に下げてから鳴らす（1 回だけ）。
      if (!ducked && (cue.id === "win" || cue.id === "lose")) {
        ducked = true;
        port.duck(WIN_DUCK_MS);
      }
    }
    return cues;
  }

  function applySettings(next: AudioSettings): void {
    settings = { ...next };
    if (disposed || !enabled) return;
    port.setVolumes(settings);
    if (settings.bgm > 0 && !bgmOn) {
      bgmOn = true;
      port.setBgm(true);
    } else if (settings.bgm <= 0 && bgmOn) {
      bgmOn = false;
      port.setBgm(false);
    }
  }

  function toggleBgm(): AudioSettings {
    const next: AudioSettings = { ...settings, bgm: settings.bgm > 0 ? 0 : BGM_ON_VOLUME };
    applySettings(next);
    input.onSettingsChange?.(next);
    return next;
  }

  async function unlock(): Promise<void> {
    if (disposed || !enabled || unlocked) return;
    unlocked = true;
    await port.unlock();
    // 保存済みの設定で BGM が ON のままでも、解錠後に鳴らす。
    if (!bgmOn && settings.bgm > 0) {
      bgmOn = true;
      port.setBgm(true);
    }
  }

  function setEnabled(next: boolean): void {
    if (disposed || enabled === next) return;
    enabled = next;
    if (!enabled && bgmOn) {
      bgmOn = false;
      port.setBgm(false);
    } else if (enabled && !bgmOn && settings.bgm > 0) {
      bgmOn = true;
      port.setBgm(true);
    }
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    bgmOn = false;
    port.dispose();
  }

  return {
    port,
    update,
    applySettings,
    toggleBgm,
    unlock,
    setEnabled,
    dispose,
    currentSettings: () => ({ ...settings }),
  };
}

export type UseGameAudioInput = {
  snapshot: GameAudioSnapshot | null;
  settings: AudioSettings;
  onSettingsChange: (settings: AudioSettings) => void;
  /** 既定 true。false にすると鳴らさない（SSR・ミュート用途）。 */
  enabled?: boolean;
  /** 再生ポートの差し替え（テスト・SSR 用）。未指定なら Web Audio の engine。 */
  port?: AudioPort;
  /** 実際に鳴らした cue の通知（`data-audio-cue` と開発ログ用）。 */
  onCue?: (cues: AudioCue[]) => void;
};

export type UseGameAudioResult = {
  port: AudioPort;
  toggleBgm: () => void;
  settings: AudioSettings;
};

export function useGameAudio(input: UseGameAudioInput): UseGameAudioResult {
  const [port] = useState<AudioPort>(() => input.port ?? createAudioEngine());
  const sessionRef = useRef<GameAudioSession | null>(null);
  const settingsRef = useRef(input.settings);
  const onChangeRef = useRef(input.onSettingsChange);
  const onCueRef = useRef(input.onCue);
  const enabledRef = useRef(input.enabled ?? true);

  // 最新の props を effect から読むための鏡（依存に props を入れて作り直さない）。
  useEffect(() => {
    settingsRef.current = input.settings;
    onChangeRef.current = input.onSettingsChange;
    onCueRef.current = input.onCue;
    enabledRef.current = input.enabled ?? true;
  }, [input.settings, input.onSettingsChange, input.onCue, input.enabled]);

  // セッションはマウント中だけ生きる。解除で dispose（AudioContext を閉じる）。
  useEffect(() => {
    const session = createGameAudioSession({
      port,
      settings: settingsRef.current,
      enabled: enabledRef.current,
      onSettingsChange: (next) => onChangeRef.current(next),
    });
    sessionRef.current = session;
    // マウント時に音量だけ反映する（bgm が 0 なら何も鳴らない）。
    session.applySettings(settingsRef.current);
    return () => {
      sessionRef.current = null;
      session.dispose();
    };
  }, [port]);

  // 設定が変わったら音量と BGM の ON/OFF を反映する。
  useEffect(() => {
    sessionRef.current?.setEnabled(input.enabled ?? true);
    sessionRef.current?.applySettings(input.settings);
  }, [input.settings, input.enabled]);

  // snapshot の差分を鳴らす。同じ snapshot では deriveAudioCues が空を返す（冪等）。
  useEffect(() => {
    const cues = sessionRef.current?.update(input.snapshot) ?? [];
    if (cues.length > 0) onCueRef.current?.(cues);
  }, [input.snapshot]);

  // 初回のクリック / キー入力で AudioContext を解錠する（1 回だけ）。
  useEffect(() => {
    const onGesture = () => {
      void sessionRef.current?.unlock();
    };
    window.addEventListener("pointerdown", onGesture, { once: true, capture: true });
    window.addEventListener("keydown", onGesture, { once: true, capture: true });
    return () => {
      window.removeEventListener("pointerdown", onGesture, { capture: true });
      window.removeEventListener("keydown", onGesture, { capture: true });
    };
  }, []);

  const toggleBgm = useCallback(() => {
    const session = sessionRef.current;
    if (session) {
      session.toggleBgm();
      return;
    }
    // まだ effect が走っていない（SSR・初回レンダー直後）ときは設定だけ進める。
    const current = settingsRef.current;
    const next: AudioSettings = { ...current, bgm: current.bgm > 0 ? 0 : BGM_ON_VOLUME };
    settingsRef.current = next;
    onChangeRef.current(next);
  }, []);

  return { port, toggleBgm, settings: input.settings };
}
