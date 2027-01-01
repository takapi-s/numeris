import { createServer } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import {
  DECK_CARD_COUNT,
  canDrawAny,
  cardSignature,
  checkCardConservation,
  handCounts,
  listLegalPlays,
  totalCardCount,
} from "../apps/client/app/game/domain/autoplay";
import {
  PlayerHttp,
  chooseAction,
  compareActionIds,
  createCookieJar,
  decideRunMode,
  extractRoomCode,
  fallbackActionFor,
  isProdLikeUrl,
  parseArgs,
  pickGameRouteData,
  runOnce,
  verifySeqContinuity,
} from "./autoplay-http.mjs";

/* ------------------------------------------------------------------ */
/* 安全ゲート                                                          */
/* ------------------------------------------------------------------ */

describe("本番判定", () => {
  it("workers.dev と numeris. を本番らしいと判定する", () => {
    expect(isProdLikeUrl("https://numeris.example.workers.dev")).toBe(true);
    expect(isProdLikeUrl("https://numeris.takapi.dev")).toBe(true);
    expect(isProdLikeUrl("https://app.numeris.jp")).toBe(true);
  });

  it("localhost / 127.0.0.1 / 無関係なホストは本番ではない", () => {
    expect(isProdLikeUrl("http://localhost:5173")).toBe(false);
    expect(isProdLikeUrl("http://127.0.0.1:8787")).toBe(false);
    expect(isProdLikeUrl("https://staging.example.com")).toBe(false);
    expect(isProdLikeUrl("not a url")).toBe(false);
  });
});

describe("実行モード", () => {
  const base = { execute: false, confirmProd: false, allowProd: false, prodLike: false };

  it("明示フラグが無ければドライラン", () => {
    expect(decideRunMode(base).mode).toBe("dry");
    expect(decideRunMode({ ...base, prodLike: true }).mode).toBe("dry");
  });

  it("本番で E2E_ALLOW_PROD=1 が無ければ拒否", () => {
    const result = decideRunMode({ ...base, execute: true, prodLike: true });
    expect(result.mode).toBe("refuse");
    expect(result.reason).toContain("E2E_ALLOW_PROD=1");
  });

  it("本番で --confirm-prod が無ければ拒否", () => {
    const result = decideRunMode({ ...base, execute: true, prodLike: true, allowProd: true });
    expect(result.mode).toBe("refuse");
    expect(result.reason).toContain("--confirm-prod");
  });

  it("本番は 2 つのゲートが揃ったときだけ実行する", () => {
    expect(
      decideRunMode({ execute: true, confirmProd: true, allowProd: true, prodLike: true }).mode,
    ).toBe("run");
  });

  it("ローカルは --execute だけで実行する", () => {
    expect(decideRunMode({ ...base, execute: true }).mode).toBe("run");
  });
});

/* ------------------------------------------------------------------ */
/* CLI                                                                 */
/* ------------------------------------------------------------------ */

describe("引数", () => {
  it("既定はドライランで 300 操作", () => {
    const options = parseArgs([], {});
    expect(options.execute).toBe(false);
    expect(options.confirmProd).toBe(false);
    expect(options.maxActions).toBe(300);
    expect(options.drawPolicy).toBe("play-first");
    expect(options.baseUrl).toBe("http://localhost:5173");
  });

  it("E2E_BASE_URL と DATABASE_URL を環境変数から読む", () => {
    const options = parseArgs([], {
      E2E_BASE_URL: "https://example.com/",
      DATABASE_URL: "postgres://x",
    });
    expect(options.baseUrl).toBe("https://example.com");
    expect(options.databaseUrl).toBe("postgres://x");
  });

  it("不明な引数と不正な値は例外", () => {
    expect(() => parseArgs(["--wat"], {})).toThrow("不明な引数");
    expect(() => parseArgs(["--max-actions", "0"], {})).toThrow("--max-actions");
    expect(() => parseArgs(["--draw-policy", "always"], {})).toThrow("--draw-policy");
    expect(() => parseArgs(["--base-url", "ftp://x"], {})).toThrow("--base-url");
  });

  it("--keep-data は後始末を止める", () => {
    expect(parseArgs(["--keep-data"], {}).cleanup).toBe(false);
    expect(parseArgs([], {}).cleanup).toBe(true);
  });

  it("--players は 2〜5 の整数だけを受け付ける", () => {
    expect(parseArgs([], {}).players).toBe(2);
    expect(parseArgs(["--players", "5"], {}).players).toBe(5);
    expect(() => parseArgs(["--players", "1"], {})).toThrow("--players");
    expect(() => parseArgs(["--players", "6"], {})).toThrow("--players");
    expect(() => parseArgs(["--players", "2.5"], {})).toThrow("--players");
  });
});

/* ------------------------------------------------------------------ */
/* Cookie / URL                                                       */
/* ------------------------------------------------------------------ */

describe("Cookie ジャー", () => {
  it("Set-Cookie を保存し、Cookie ヘッダに並べる", () => {
    const jar = createCookieJar();
    jar.store(["__numeris=abc; Path=/; HttpOnly", "other=1; Path=/"]);
    expect(jar.header()).toBe("__numeris=abc; other=1");
    expect(jar.get("__numeris")).toBe("abc");
  });

  it("Max-Age=0 で消える", () => {
    const jar = createCookieJar();
    jar.store(["__numeris=abc; Path=/"]);
    jar.store(["__numeris=; Max-Age=0; Path=/"]);
    expect(jar.get("__numeris")).toBeNull();
    expect(jar.size()).toBe(0);
  });

  it("過去の Expires で消える", () => {
    const jar = createCookieJar();
    jar.store(["__numeris=abc"]);
    jar.store(["__numeris=abc; Expires=Thu, 01 Jan 1970 00:00:00 GMT"]);
    expect(jar.get("__numeris")).toBeNull();
  });
});

describe("ルームコード", () => {
  it("/rooms/ABC123 から取り出す", () => {
    expect(extractRoomCode("/rooms/ABC123")).toBe("ABC123");
    expect(extractRoomCode("/rooms/abc234/")).toBe("ABC234");
  });

  it("関係ないパスは null", () => {
    expect(extractRoomCode("/game/ABC123")).toBeNull();
    expect(extractRoomCode("/rooms/")).toBeNull();
    expect(extractRoomCode(null)).toBeNull();
  });
});

/* ------------------------------------------------------------------ */
/* 行動選択                                                            */
/* ------------------------------------------------------------------ */

function card(id, color, number) {
  return { id, color, number, abilityName: null };
}

function stateWith({ hand1, hand2, discard, deck }) {
  return {
    version: 1,
    startedAt: "2026-12-03T00:00:00.000Z",
    players: [
      { playerId: "p1", displayName: "P1" },
      { playerId: "p2", displayName: "P2" },
    ],
    turnOrder: ["p1", "p2"],
    currentTurnPlayerId: "p1",
    direction: 1,
    deck,
    discardPile: discard,
    hands: { p1: hand1, p2: hand2 },
    appliedTraits: {},
    turnNumber: 1,
    status: "playing",
    winnerPlayerId: null,
    hasDrawnThisTurn: false,
  };
}

describe("1 手の選択（第1段と同じ規則）", () => {
  const abilities = new Map();

  it("出せる札があれば出す", () => {
    const state = stateWith({
      hand1: [card("h1", "red", 5)],
      hand2: [card("h2", "blue", 1)],
      discard: [card("d1", "red", 9)],
      deck: [],
    });
    const action = chooseAction(state, abilities, { random: () => 0 });
    expect(action.type).toBe("play");
    expect(action.cardId).toBe("h1");
  });

  it("出せず山札があるなら引く", () => {
    const state = stateWith({
      hand1: [card("h1", "red", 5)],
      hand2: [card("h2", "blue", 1)],
      discard: [card("d1", "green", 9)],
      deck: [card("d2", "blue", 2)],
    });
    const action = chooseAction(state, abilities, { random: () => 0 });
    expect(action.type).toBe("draw");
    expect(canDrawAny(state)).toBe(true);
  });

  it("出せず引けなければパス", () => {
    const state = stateWith({
      hand1: [card("h1", "red", 5)],
      hand2: [card("h2", "blue", 1)],
      discard: [card("d1", "green", 9)],
      deck: [],
    });
    expect(canDrawAny(state)).toBe(false);
    const action = chooseAction(state, abilities, { random: () => 0 });
    expect(action.type).toBe("pass");
  });

  it("引いた後は出せなくてもパスできる（引くのは 1 ターン 1 回）", () => {
    const state = {
      ...stateWith({
        hand1: [card("h1", "red", 5)],
        hand2: [card("h2", "blue", 1)],
        discard: [card("d1", "green", 9)],
        deck: [card("d2", "blue", 2)],
      }),
      hasDrawnThisTurn: true,
    };
    const action = chooseAction(state, abilities, { random: () => 0 });
    expect(action.type).toBe("pass");
  });

  it("draw-first は出せる札があってもまず引く", () => {
    const state = stateWith({
      hand1: [card("h1", "red", 5)],
      hand2: [card("h2", "blue", 1)],
      discard: [card("d1", "red", 9)],
      deck: [card("d2", "blue", 2)],
    });
    const action = chooseAction(state, abilities, { drawPolicy: "draw-first", random: () => 0 });
    expect(action.type).toBe("draw");
  });

  it("listLegalPlays が色一致を合法手として返す", () => {
    const state = stateWith({
      hand1: [card("h1", "red", 5), card("h2", "blue", 5)],
      hand2: [card("h3", "green", 1)],
      discard: [card("d1", "red", 9)],
      deck: [],
    });
    const legal = listLegalPlays(state, "p1", abilities);
    expect(legal.map((p) => p.card.id)).toEqual(["h1"]);
  });
});

describe("4xx の代替手", () => {
  const base = {
    hand1: [card("h1", "red", 5)],
    hand2: [card("h2", "blue", 1)],
    discard: [card("d1", "green", 9)],
  };

  it("出札が弾かれたら、引けるなら引く", () => {
    const state = stateWith({ ...base, deck: [card("d2", "blue", 2)] });
    const fallback = fallbackActionFor(state, { type: "play" });
    expect(fallback?.type).toBe("draw");
  });

  it("引けないならパス", () => {
    const state = stateWith({ ...base, deck: [] });
    const fallback = fallbackActionFor(state, { type: "play" });
    expect(fallback?.type).toBe("pass");
  });

  it("引いた後の出札が弾かれたらパス", () => {
    const state = {
      ...stateWith({ ...base, deck: [card("d2", "blue", 2)] }),
      hasDrawnThisTurn: true,
    };
    expect(fallbackActionFor(state, { type: "play" })?.type).toBe("pass");
  });

  it("draw が弾かれたらパス、引いた後の pass が弾かれたら代替なし", () => {
    const state = stateWith({ ...base, deck: [card("d2", "blue", 2)] });
    expect(fallbackActionFor(state, { type: "draw" })?.type).toBe("pass");
    expect(fallbackActionFor({ ...state, hasDrawnThisTurn: true }, { type: "pass" })).toBeNull();
  });
});

/* ------------------------------------------------------------------ */
/* 検証関数                                                            */
/* ------------------------------------------------------------------ */

describe("カード保存則", () => {
  it("60 枚なら OK、1 枚消すと NG", () => {
    const cards = Array.from({ length: 60 }, (_, i) => card(`c${i}`, "red", i % 10));
    const state = stateWith({
      hand1: cards.slice(0, 1),
      hand2: cards.slice(1, 2),
      discard: cards.slice(2, 3),
      deck: cards.slice(3),
    });
    const signature = cardSignature(state);
    expect(totalCardCount(state)).toBe(DECK_CARD_COUNT);
    expect(checkCardConservation(state, signature)).toBeNull();

    const broken = { ...state, deck: state.deck.slice(1) };
    expect(totalCardCount(broken)).toBe(59);
    expect(checkCardConservation(broken, signature)).toContain("60");
  });

  it("枚数が同じでも ID がすり替わると NG", () => {
    const cards = Array.from({ length: 60 }, (_, i) => card(`c${i}`, "red", i % 10));
    const state = stateWith({
      hand1: [cards[0]],
      hand2: [cards[1]],
      discard: [cards[2]],
      deck: cards.slice(3),
    });
    const signature = cardSignature(state);
    const replaced = {
      ...state,
      deck: [{ ...state.deck[0], id: "swapped" }, ...state.deck.slice(1)],
    };
    expect(checkCardConservation(replaced, signature)).toContain("欠落");
  });
});

describe("seq 連続性", () => {
  it("1..N は OK", () => {
    expect(verifySeqContinuity([1, 2, 3, 4])).toMatchObject({ ok: true, total: 4 });
  });

  it("飛びは検出する", () => {
    const result = verifySeqContinuity([1, 2, 4]);
    expect(result.ok).toBe(false);
    expect(result.problems[0]).toContain("飛んでいます");
  });

  it("重複は検出する", () => {
    const result = verifySeqContinuity([1, 1, 2]);
    expect(result.ok).toBe(false);
    expect(result.problems[0]).toContain("重複");
  });
});

describe("action_id 突合", () => {
  it("3 つ揃えば一致", () => {
    const result = compareActionIds(["a", "b"], ["a", "b"], ["a", "b"]);
    expect(result.ok).toBe(true);
    expect(result.sent).toBe(2);
  });

  it("ui_events 側の欠落を名指しする", () => {
    const result = compareActionIds(["a", "b"], ["a"], ["a", "b"]);
    expect(result.ok).toBe(false);
    expect(result.missingInUi).toEqual(["b"]);
  });

  it("game_events 側の欠落を名指しする", () => {
    const result = compareActionIds(["a", "b"], ["a", "b"], ["b"]);
    expect(result.ok).toBe(false);
    expect(result.missingInGame).toEqual(["a"]);
  });

  it("送っていない id が DB にあれば余剰として出す", () => {
    const result = compareActionIds(["a"], ["a", "x"], ["a", "y"]);
    expect(result.extraInUi).toEqual(["x"]);
    expect(result.extraInGame).toEqual(["y"]);
  });
});

describe("loaderData の取り出し", () => {
  it("game を持つ route を選ぶ", () => {
    const picked = pickGameRouteData({
      root: { data: { foo: 1 } },
      "routes/game.$roomID": { data: { room: { id: 1 }, game: { id: 7 }, me: {}, abilities: [] } },
    });
    expect(picked?.routeId).toBe("routes/game.$roomID");
    expect(picked?.data.game.id).toBe(7);
  });

  it("game が null でも route は選ぶ（開始前の判定に使う）", () => {
    const picked = pickGameRouteData({
      "routes/game.$roomID": { data: { room: { id: 1 }, game: null, me: {}, abilities: [] } },
    });
    expect(picked?.data.game).toBeNull();
  });

  it("該当 route が無ければ null", () => {
    expect(pickGameRouteData({ root: { data: {} } })).toBeNull();
    expect(pickGameRouteData(null)).toBeNull();
  });
});

/* ------------------------------------------------------------------ */
/* モックサーバーで HTTP 経路を通す                                    */
/* ------------------------------------------------------------------ */

/** turbo-stream v2 の最小エンコーダ（テスト用。1 行 1 値）。 */
function encodeTurboStream(root) {
  const parts = [];
  let next = 0;
  const flatten = (value) => {
    if (value === null) return -5;
    if (value === undefined) return -7;
    const type = typeof value;
    if (type === "number" || type === "string" || type === "boolean") {
      const index = next++;
      parts[index] = JSON.stringify(value);
      return index;
    }
    const index = next++;
    parts[index] = "";
    if (Array.isArray(value)) {
      parts[index] = `[${value.map((item) => flatten(item)).join(",")}]`;
      return index;
    }
    const entries = Object.entries(value).map(
      ([key, item]) => `"_${flatten(key)}":${flatten(item)}`,
    );
    parts[index] = `{${entries.join(",")}}`;
    return index;
  };
  flatten(root);
  return `[${parts.join(",")}]\n`;
}

function createMockGame(playerCount = 2) {
  if (playerCount === 2) {
    const deck = Array.from({ length: 57 }, (_, i) => card(`c_${i + 3}`, "blue", i % 10));
    const state = {
      version: 1,
      startedAt: "2026-12-03T00:00:00.000Z",
      players: [
        { playerId: "p1", displayName: "P1" },
        { playerId: "p2", displayName: "P2" },
      ],
      turnOrder: ["p1", "p2"],
      currentTurnPlayerId: "p1",
      direction: 1,
      deck,
      discardPile: [card("c_2", "green", 9)],
      hands: { p1: [card("c_0", "green", 3)], p2: [card("c_1", "green", 4)] },
      appliedTraits: {},
      turnNumber: 1,
      status: "playing",
      winnerPlayerId: null,
      hasDrawnThisTurn: false,
    };
    return state;
  }

  // 5 人: 各手札 2 枚（場と同じ青）・場 1 枚・残りが山札で合計 60 枚。
  const turnOrder = Array.from({ length: playerCount }, (_, i) => `p${i + 1}`);
  const hands = {};
  for (const [i, playerId] of turnOrder.entries()) {
    hands[playerId] = [card(`h${i + 1}_0`, "blue", i + 1), card(`h${i + 1}_1`, "blue", i + 4)];
  }
  const deckSize = DECK_CARD_COUNT - 2 * playerCount - 1;
  const deck = Array.from({ length: deckSize }, (_, i) => card(`d_${i}`, "blue", i % 10));
  return {
    version: 1,
    startedAt: "2026-12-03T00:00:00.000Z",
    players: turnOrder.map((playerId, i) => ({ playerId, displayName: `P${i + 1}` })),
    turnOrder,
    currentTurnPlayerId: turnOrder[0],
    direction: 1,
    deck,
    discardPile: [card("top", "blue", 9)],
    hands,
    appliedTraits: {},
    turnNumber: 1,
    status: "playing",
    winnerPlayerId: null,
    hasDrawnThisTurn: false,
  };
}

async function startMockServer({
  failAction = false,
  rejectFirstPlay = false,
  playerCount = 2,
} = {}) {
  const game = createMockGame(playerCount);
  const requests = [];
  const registered = [];
  const actionIds = [];
  let rejectedOnce = false;
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => {
      const url = new URL(req.url, "http://localhost");
      requests.push(`${req.method} ${url.pathname}${url.search}`);
      const form = new URLSearchParams(body);
      const sendJsonTurbo = (payload) => {
        const encoded = encodeTurboStream(payload);
        res.writeHead(200, { "content-type": "text/x-script" });
        res.end(encoded);
      };

      if (req.method === "POST" && url.pathname === "/player/setup") {
        const displayName = form.get("displayName") ?? "anon";
        registered.push(displayName);
        res.writeHead(302, {
          location: "/",
          "set-cookie": `__numeris=${displayName}; Path=/; HttpOnly`,
        });
        res.end();
        return;
      }
      if (req.method === "POST" && url.pathname === "/") {
        const intent = form.get("intent");
        if (intent === "create_room" || intent === "join_by_code") {
          res.writeHead(302, { location: "/rooms/ABC123" });
          res.end();
          return;
        }
        res.writeHead(400);
        res.end("bad intent");
        return;
      }
      if (req.method === "GET" && url.pathname === "/rooms/ABC123") {
        res.writeHead(200, { "content-type": "text/html" });
        res.end("<html>room</html>");
        return;
      }
      if (req.method === "POST" && url.pathname === "/rooms/ABC123") {
        res.writeHead(302, { location: "/game/ABC123" });
        res.end();
        return;
      }
      if (req.method === "GET" && url.pathname === "/game/ABC123.data") {
        game.players = registered.map((name, i) => ({
          playerId: `p${i + 1}`,
          displayName: name,
        }));
        sendJsonTurbo({
          "routes/game.$roomID": {
            data: {
              room: { id: 1, publicId: "pub", code: "ABC123" },
              game: { id: 99, state: structuredClone(game) },
              me: { playerId: "p1", displayName: "P1", wins: 0 },
              abilities: [],
            },
          },
        });
        return;
      }
      if (req.method === "POST" && url.pathname === "/game/ABC123.data") {
        if (failAction) {
          res.writeHead(500, { "content-type": "text/html" });
          res.end("<html>boom</html>");
          return;
        }
        const intent = form.get("intent");
        const actionId = form.get("actionId");
        if (intent === "play") {
          const cardId = form.get("cardId");
          const hand = game.hands[game.currentTurnPlayerId];
          const index = hand.findIndex((c) => c.id === cardId);
          if (index < 0) {
            res.writeHead(400);
            res.end("Card not in hand");
            return;
          }
          if (rejectFirstPlay && !rejectedOnce) {
            rejectedOnce = true;
            res.writeHead(400);
            res.end("Cannot play this card");
            return;
          }
          const [played] = hand.splice(index, 1);
          game.discardPile.unshift(played);
          game.turnNumber += 1;
          game.hasDrawnThisTurn = false;
          if (actionId) actionIds.push(actionId);
          if (hand.length === 0) {
            game.status = "finished";
            game.winnerPlayerId = game.currentTurnPlayerId;
          } else {
            const current = game.turnOrder.indexOf(game.currentTurnPlayerId);
            game.currentTurnPlayerId = game.turnOrder[(current + 1) % game.turnOrder.length];
          }
        } else if (intent === "draw") {
          const hand = game.hands[game.currentTurnPlayerId];
          const drawn = game.deck.shift();
          if (!drawn || game.hasDrawnThisTurn) {
            res.writeHead(400);
            res.end("draw できません");
            return;
          }
          hand.push(drawn);
          game.hasDrawnThisTurn = true;
        } else {
          res.writeHead(400);
          res.end("unsupported in mock");
          return;
        }
        sendJsonTurbo({ "routes/game.$roomID": { data: null } });
        return;
      }
      res.writeHead(404);
      res.end("not found");
    });
  });
  await new Promise((resolvePromise) => server.listen(0, "127.0.0.1", resolvePromise));
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;
  return {
    baseUrl,
    requests,
    actionIds,
    close: () => new Promise((resolvePromise) => server.close(resolvePromise)),
    game,
  };
}

describe("HTTP 自動プレイ（モックサーバー）", () => {
  let mock = null;
  afterEach(async () => {
    if (mock) await mock.close();
    mock = null;
  });

  it("作成→参加→開始→1 手で決着まで通り、保存則と 5xx を数える", async () => {
    mock = await startMockServer();
    const options = parseArgs(["--execute", "--base-url", mock.baseUrl], {});
    const summary = await runOnce(options, {}, false);

    expect(summary.status).toBe("finished");
    expect(summary.actions).toBe(1);
    expect(summary.winner).toMatch(/^e2e-a-/);
    expect(summary.http5xx).toBe(0);
    expect(summary.http4xx).toBe(0);
    expect(summary.anomalies).toEqual([]);
    expect(summary.cards.total).toBe(DECK_CARD_COUNT);
    expect(summary.cards.signatureStable).toBe(true);
    expect(summary.actionIds).toHaveLength(1);
    // 全リクエストに x-e2e が載っている（モックは受け取った内容を記録しないので、ヘッダは別テストで確認）
    expect(summary.requests).toBe(10);
    expect(mock.requests).toEqual([
      "POST /player/setup",
      "POST /player/setup",
      "POST /?index",
      "POST /?index",
      "GET /rooms/ABC123",
      "GET /rooms/ABC123",
      "POST /rooms/ABC123",
      "GET /game/ABC123.data",
      "POST /game/ABC123.data",
      "GET /game/ABC123.data",
    ]);
    // 手札が 1 枚減り、捨て札が 1 枚増えている（60 枚は不変）
    expect(mock.game.hands.p1).toHaveLength(0);
    expect(mock.game.discardPile).toHaveLength(2);
  });

  it("5 人でも参加・各自の手番で操作・決着まで通る", async () => {
    mock = await startMockServer({ playerCount: 5 });
    const options = parseArgs(["--execute", "--players", "5", "--base-url", mock.baseUrl], {});
    const summary = await runOnce(options, {}, false);

    // 参加 5 人（a〜e）と、状態から解決した playerId が全員揃っている
    expect(summary.playerCount).toBe(5);
    expect(Object.keys(summary.players)).toEqual(["a", "b", "c", "d", "e"]);
    expect(Object.values(summary.playerIds).filter(Boolean)).toHaveLength(5);
    expect(new Set(Object.values(summary.playerIds)).size).toBe(5);

    // 5 人分の setup / (create 1 + join 4) / room GET が送られている
    expect(mock.requests.filter((req) => req === "POST /player/setup")).toHaveLength(5);
    expect(mock.requests.filter((req) => req === "POST /?index")).toHaveLength(5);
    expect(mock.requests.filter((req) => req === "GET /rooms/ABC123")).toHaveLength(5);

    // 全員が自分の手番で操作している（p1〜p5 が 1 回以上）
    expect(summary.actionsLog.map((action) => action.actor).length).toBeGreaterThanOrEqual(5);
    expect(new Set(summary.actionsLog.map((action) => action.actor)).size).toBe(5);
    expect(summary.actions).toBe(6); // p1..p5 が 1 枚ずつ出し、p1 の 2 枚目で決着
    expect(summary.status).toBe("finished");
    expect(summary.winner).toMatch(/^e2e-a-/);

    // 保存則・5xx 計数
    expect(summary.cards.total).toBe(DECK_CARD_COUNT);
    expect(summary.cards.signatureStable).toBe(true);
    expect(summary.http5xx).toBe(0);
    expect(summary.http4xx).toBe(0);
    expect(summary.anomalies).toEqual([]);

    // 送った action_id が ui / game 側（モックでは同じ列）と一致する
    const matched = compareActionIds(summary.actionIds, mock.actionIds, mock.actionIds);
    expect(matched.ok).toBe(true);
    expect(matched.sent).toBe(summary.actions);
    expect(summary.requests).toBe(17 + summary.actions * 2);
  });

  it("4xx は不正操作として記録し、別の手で続行する", async () => {
    mock = await startMockServer({ rejectFirstPlay: true });
    const options = parseArgs(["--execute", "--base-url", mock.baseUrl], {});
    const summary = await runOnce(options, {}, false);

    expect(summary.http4xx).toBe(1);
    expect(summary.http5xx).toBe(0);
    expect(summary.clientErrors).toHaveLength(1);
    expect(summary.clientErrors[0]).toMatchObject({ index: 1, type: "play", status: 400 });
    // 400 になった操作は突合の対象にしない（有効になった操作だけを数える）
    expect(summary.actionIds).toHaveLength(3);
    expect(summary.anomalies).toEqual([]);
    expect(summary.status).toBe("finished");
    expect(summary.winner).toMatch(/^e2e-b-/);
    expect(summary.cards.total).toBe(DECK_CARD_COUNT);
    expect(summary.cards.signatureStable).toBe(true);
  });

  it("5xx は失敗として数え、anomaly に残す", async () => {
    mock = await startMockServer({ failAction: true });
    const options = parseArgs(["--execute", "--base-url", mock.baseUrl], {});
    const summary = await runOnce(options, {}, false);

    expect(summary.http5xx).toBe(1);
    expect(summary.status).toBe("playing");
    expect(summary.anomalies.map((a) => a.kind)).toContain("server_error");
  });

  it("全リクエストに x-e2e: 1 が付く", async () => {
    const seenHeaders = [];
    const server = createServer((req, res) => {
      seenHeaders.push(req.headers["x-e2e"]);
      res.writeHead(302, { location: "/", "set-cookie": "__numeris=x; Path=/" });
      res.end();
    });
    await new Promise((resolvePromise) => server.listen(0, "127.0.0.1", resolvePromise));
    const { port } = server.address();
    const player = new PlayerHttp({
      baseUrl: `http://127.0.0.1:${port}`,
      displayName: "e2e-x",
      timeoutMs: 5000,
      recorder: [],
      tag: "test",
    });
    const { response } = await player.request("POST", "/player/setup", {
      form: { displayName: "x" },
    });
    await player.discard(response);
    await new Promise((resolvePromise) => server.close(resolvePromise));
    expect(seenHeaders).toEqual(["1"]);
    expect(player.jar.get("__numeris")).toBe("x");
  });
});

/* ------------------------------------------------------------------ */
/* 参照: 未使用の import を落とすための型確認                          */
/* ------------------------------------------------------------------ */

describe("参照整合（第1段との共有）", () => {
  it("handCounts は turnOrder の全員を返す", () => {
    const state = createMockGame();
    expect(handCounts(state)).toEqual({ p1: 1, p2: 1 });
  });
});
