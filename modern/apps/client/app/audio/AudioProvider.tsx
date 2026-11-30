/**
 * 音の Provider。`root.tsx` の `<Outlet />` の外側に 1 つだけ置く。
 *
 * - `AudioEngine` はここで 1 つだけ生成し、Context で配る（画面ごとに作らない）
 * - **画面遷移で `dispose` しない**（Provider がアンマウントされたときだけ閉じる）
 * - BGM の開始/停止は `providerController` の 1 箇所だけ
 * - `unlock()` は初回のクリック/キー入力を `{ once: true }` で拾う
 */

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import type { AudioPort } from "./AudioPort";
import { createNullAudioPort } from "./AudioPort";
import { AUDIO_DEFAULTS, type AudioSettings, loadAudioSettings, saveAudioSettings } from "./audioSettings";
import { createAudioEngine } from "./engine";
import { type AudioProviderController, createAudioProviderController } from "./providerController";

export type AudioContextValue = {
  port: AudioPort;
  settings: AudioSettings;
  toggleBgm: () => void;
};

const AudioCtx = createContext<AudioContextValue | null>(null);

export function AudioProvider({
  children,
  port,
}: {
  children: React.ReactNode;
  /** テスト用の差し替え。未指定なら Web Audio の engine を 1 つ作る。 */
  port?: AudioPort;
}) {
  const [enginePort] = useState<AudioPort>(() => port ?? createAudioEngine());
  const [settings, setSettings] = useState<AudioSettings>(AUDIO_DEFAULTS);
  const controllerRef = useRef<AudioProviderController | null>(null);

  useEffect(() => {
    const controller = createAudioProviderController({
      port: enginePort,
      initialSettings: loadAudioSettings(),
      persist: (next) => saveAudioSettings(next),
    });
    controllerRef.current = controller;
    // 保存済みの設定を反映（BGM が ON ならここで 1 回だけ start する）。
    setSettings(controller.applySettings(loadAudioSettings()));

    const onGesture = () => {
      void controller.unlock();
    };
    // 自動再生ポリシーで 1 回目が失敗することがあるため、once にしない。
    // 成功後は engine が running を見て即返る。
    window.addEventListener("pointerdown", onGesture, { capture: true });
    window.addEventListener("keydown", onGesture, { capture: true });

    return () => {
      window.removeEventListener("pointerdown", onGesture, { capture: true });
      window.removeEventListener("keydown", onGesture, { capture: true });
      controllerRef.current = null;
      // Provider のアンマウント時だけ閉じる（画面遷移では呼ばれない）。
      controller.dispose();
    };
  }, [enginePort]);

  const toggleBgm = useCallback(() => {
    const controller = controllerRef.current;
    if (controller) {
      setSettings(controller.toggleBgm());
      return;
    }
    // effect 前（SSR・初回レンダー直後）は設定だけ進める。
    setSettings((current) => ({ ...current, bgm: current.bgm > 0 ? 0 : 0.5 }));
  }, []);

  return (
    <AudioCtx.Provider value={{ port: enginePort, settings, toggleBgm }}>
      {children}
    </AudioCtx.Provider>
  );
}

/** Provider が無い場所（テスト・SSR）では何もしないポートを返す。 */
export function useAudioEngine(): AudioPort {
  return useContext(AudioCtx)?.port ?? createNullAudioPort();
}

export function useAudioSettings(): { settings: AudioSettings; toggleBgm: () => void } {
  const value = useContext(AudioCtx);
  return {
    settings: value?.settings ?? AUDIO_DEFAULTS,
    toggleBgm: value?.toggleBgm ?? (() => {}),
  };
}
