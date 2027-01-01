import { afterEach, describe, expect, it, vi } from "vitest";
import { type ContextLike, type GainLike, type SourceLike, createAudioEngine } from "./engine";

type FakeGain = GainLike & { ramps: number[]; connected: unknown[] };
type FakeSource = SourceLike & { started: boolean; stopped: boolean; connected: unknown[] };

function fakeGain(): FakeGain {
  const node: FakeGain = {
    ramps: [],
    connected: [],
    gain: {
      value: 0,
      setValueAtTime(value: number) {
        node.gain.value = value;
      },
      linearRampToValueAtTime(value: number) {
        node.ramps.push(value);
        node.gain.value = value;
      },
      cancelScheduledValues() {},
    },
    connect(target: unknown) {
      node.connected.push(target);
      return target;
    },
    disconnect() {},
  };
  return node;
}

function fakeSource(): FakeSource {
  const node: FakeSource = {
    buffer: null,
    loop: false,
    started: false,
    stopped: false,
    connected: [],
    onended: null,
    connect(target: unknown) {
      node.connected.push(target);
      return target;
    },
    start() {
      node.started = true;
    },
    stop() {
      node.stopped = true;
    },
  };
  return node;
}

function fakeContext() {
  const gains: FakeGain[] = [];
  const sources: FakeSource[] = [];
  let resumeCalls = 0;
  let closeCalls = 0;
  const ctx = {
    state: "suspended",
    currentTime: 0,
    destination: { name: "destination" },
    async resume() {
      resumeCalls += 1;
      ctx.state = "running";
    },
    async close() {
      closeCalls += 1;
    },
    createGain() {
      const node = fakeGain();
      gains.push(node);
      return node;
    },
    createBufferSource() {
      const node = fakeSource();
      sources.push(node);
      return node;
    },
    async decodeAudioData() {
      return { decoded: true };
    },
  };
  return {
    ctx: ctx as unknown as ContextLike,
    gains,
    sources,
    resumeCalls: () => resumeCalls,
    closeCalls: () => closeCalls,
  };
}

function fakeFetch(fail = false) {
  const calls: string[] = [];
  const impl = async (url: string) => {
    calls.push(url);
    if (fail) throw new Error("network down");
    return {
      ok: true,
      arrayBuffer: async () => new ArrayBuffer(8),
    };
  };
  return { impl, calls };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 6; i += 1) await Promise.resolve();
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("createAudioEngine", () => {
  it("AudioContext は遅延生成（play まで作らない）", async () => {
    const createContext = vi.fn(() => fakeContext().ctx);
    const { impl } = fakeFetch();
    const engine = createAudioEngine({ createContext, fetchImpl: impl });

    expect(createContext).not.toHaveBeenCalled();
    engine.play("draw");
    await flush();
    expect(createContext).toHaveBeenCalledTimes(1);
  });

  it("unlock は 1 回だけ実効（2 回呼んでも resume は 1 回）", async () => {
    const fake = fakeContext();
    const { impl } = fakeFetch();
    const engine = createAudioEngine({ ctx: fake.ctx, fetchImpl: impl });

    await engine.unlock();
    await engine.unlock();
    expect(fake.resumeCalls()).toBe(1);
    expect(fake.ctx.state).toBe("running");
  });

  it("play は sfxGain に接続して start する", async () => {
    const fake = fakeContext();
    const { impl } = fakeFetch();
    const engine = createAudioEngine({ ctx: fake.ctx, fetchImpl: impl });

    engine.play("play");
    await flush();

    expect(fake.gains.length).toBe(2); // sfxGain, bgmGain
    expect(fake.sources.length).toBe(1);
    expect(fake.sources[0].connected[0]).toBe(fake.gains[0]);
    expect(fake.sources[0].started).toBe(true);
  });

  it("同じ音は再フェッチしない（バッファキャッシュ）", async () => {
    const fake = fakeContext();
    const fetcher = fakeFetch();
    const engine = createAudioEngine({ ctx: fake.ctx, fetchImpl: fetcher.impl });

    engine.play("draw");
    await flush();
    engine.play("draw");
    await flush();

    expect(fetcher.calls).toEqual(["/sfx/se.draw.mp3"]);
    expect(fake.sources.length).toBe(2);
  });

  it("同時再生は 8 上限で、超えたら最古を止める", async () => {
    const fake = fakeContext();
    const { impl } = fakeFetch();
    const engine = createAudioEngine({ ctx: fake.ctx, fetchImpl: impl });

    for (let i = 0; i < 10; i += 1) engine.play("draw");
    await flush();

    expect(fake.sources.length).toBe(10);
    const stopped = fake.sources.filter((s) => s.stopped);
    expect(stopped.length).toBe(2);
    expect(fake.sources[0].stopped).toBe(true);
    expect(fake.sources[1].stopped).toBe(true);
    expect(fake.sources[9].stopped).toBe(false);
  });

  it("duck は BGM を半分に下げ、指定時間で戻す", async () => {
    vi.useFakeTimers();
    const fake = fakeContext();
    const { impl } = fakeFetch();
    const engine = createAudioEngine({ ctx: fake.ctx, fetchImpl: impl });

    engine.setVolumes({ sfx: 0.6, bgm: 0.8 });
    engine.setBgm(true);
    await flush();

    const bgmGain = fake.gains[1];
    engine.duck(200);
    expect(bgmGain.ramps.at(-1)).toBeCloseTo(0.4, 5);

    await vi.advanceTimersByTimeAsync(200);
    expect(bgmGain.ramps.at(-1)).toBeCloseTo(0.8, 5);
  });

  it("setBgm(true) はループ再生、false で停止する", async () => {
    vi.useFakeTimers();
    const fake = fakeContext();
    const { impl, calls } = fakeFetch();
    const engine = createAudioEngine({ ctx: fake.ctx, fetchImpl: impl });

    engine.setBgm(true);
    await flush();
    expect(calls).toContain("/bgm/p3-upbeat-30s.mp3");
    const bgm = fake.sources[0];
    expect(bgm.loop).toBe(true);
    expect(bgm.connected[0]).toBe(fake.gains[1]);

    engine.setBgm(false);
    await vi.advanceTimersByTimeAsync(200);
    expect(bgm.stopped).toBe(true);
  });

  it("読み込み失敗でも例外を投げず、warn は 1 回まで", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const fake = fakeContext();
    const { impl } = fakeFetch(true);
    const engine = createAudioEngine({ ctx: fake.ctx, fetchImpl: impl });

    expect(() => engine.play("error")).not.toThrow();
    await flush();
    engine.play("draw");
    await flush();

    expect(fake.sources.length).toBe(0);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("dispose で close し、以後の play は何もしない", async () => {
    const fake = fakeContext();
    const { impl } = fakeFetch();
    const engine = createAudioEngine({ ctx: fake.ctx, fetchImpl: impl });

    engine.play("draw");
    await flush();
    engine.dispose();

    expect(fake.closeCalls()).toBe(1);
    expect(fake.sources[0].stopped).toBe(true);
    expect(engine.currentContext()).toBeNull();

    engine.play("play");
    await flush();
    expect(fake.sources.length).toBe(1);
  });
});
