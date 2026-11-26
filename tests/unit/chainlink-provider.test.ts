import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ChainlinkProvider, chainlinkConfigFromEnv } from "@/lib/providers/chainlink/client";
import { ProviderError, type StreamStatus, type Tick } from "@/lib/providers/types";
import { clearCandlesCache, createCandlesService } from "@/lib/server/candles";
import { clearCatalogCache, getCatalog } from "@/lib/server/symbols";
import { TF_CONFIG } from "@/lib/timeframes";
import { FAKE_KEY, FAKE_USER, FakeChainlink, type Framing } from "../support/fake-chainlink";

let fake: FakeChainlink;
let baseUrl: string;
const fastStream = { watchdogMs: 400, staleMs: 300, backoffMinMs: 20, backoffMaxMs: 50, log: () => {} };
const provider = () => new ChainlinkProvider({ baseUrl, userId: FAKE_USER, apiKey: FAKE_KEY }, { stream: fastStream });

beforeAll(async () => {
  fake = new FakeChainlink({ tickMs: 50, heartbeatMs: 100 });
  baseUrl = await fake.listen();
});
afterAll(() => fake.close());
beforeEach(() => {
  fake.force401 = 0;
  fake.stallStreams = false;
  fake.framing = "split";
  fake.tickMs = 50;
  clearCatalogCache();
  clearCandlesCache();
});

/** Collect ticks/statuses from a subscription until `until` holds. */
async function watch(p: ChainlinkProvider, symbols: string[], until: (s: { ticks: Tick[]; statuses: StreamStatus[] }) => boolean, timeoutMs = 4000) {
  const state = { ticks: [] as Tick[], statuses: [] as StreamStatus[] };
  const stop = p.subscribe(symbols, (t) => state.ticks.push(t), (s) => state.statuses.push(s));
  const deadline = Date.now() + timeoutMs;
  while (!until(state) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
  return { ...state, stop };
}

describe("ChainlinkProvider REST", () => {
  it("reads groups documented as [{ id }]", async () => {
    expect(await provider().groups()).toEqual(["crypto", "forex", "equities", "equity"]);
  });

  it("zips symbol_info and the catalog dedupes the duplicate equity group", async () => {
    expect((await provider().symbols("forex")).map((s) => s.symbol)).toEqual(["EURUSD", "USDJPY"]);
    const { symbols } = await getCatalog(provider());
    expect(symbols.filter((s) => s.symbol === "AAPL")).toEqual([{ symbol: "AAPL", base: "AAPL", quote: "USD", group: "equities" }]);
  });

  it("normalizes history rows (scaled, ascending)", async () => {
    const now = Math.floor(Date.now() / 1000);
    const bars = await provider().history("BTCUSD", "5m", now - 6 * 3600, now);
    expect(bars.length).toBeGreaterThan(60);
    expect(bars[0].time).toBeLessThan(bars[1].time);
    expect(bars[0].close).toBeGreaterThan(1000);
    expect(bars[0].close).toBeLessThan(1e7);
  });

  it("maps unknown symbols to 404 and rejects oversize windows locally", async () => {
    const p = provider();
    const before = fake.counts.history;
    await expect(p.history("NOPE", "5m", 0, 100)).rejects.toMatchObject({ status: 404, code: "unknown_symbol" });
    await expect(p.history("BTCUSD", "5m", 0, TF_CONFIG["5m"].maxWindow + 1)).rejects.toMatchObject({ code: "window_too_large" });
    expect(fake.counts.history).toBe(before + 1);
  });

  it("re-authorizes once on a 401 and carries on", async () => {
    const p = provider();
    await p.groups();
    const auths = fake.counts.authorize;
    fake.force401 = 1;
    expect(await p.groups()).toContain("crypto");
    expect(fake.counts.authorize).toBe(auths + 1);
  });

  it("surfaces repeated 401s as unauthorized", async () => {
    fake.force401 = 2;
    await expect(provider().groups()).rejects.toMatchObject({ status: 401, code: "unauthorized" });
  });

  it("re-authorizes when the token expired server-side", async () => {
    const p = provider();
    await p.groups();
    fake.expireAllTokens();
    expect(await p.groups()).toContain("forex");
  });

  it("reports bad credentials clearly", async () => {
    const p = new ChainlinkProvider({ baseUrl, userId: FAKE_USER, apiKey: "wrong" });
    const err = await p.groups().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect((err as ProviderError).code).toBe("unauthorized");
  });

  it("chunks long ranges so no upstream request exceeds the window (via the candles service)", async () => {
    const getCandles = createCandlesService(provider());
    const now = Math.floor(Date.now() / 1000);
    fake.historyQueries.length = 0;
    const r = await getCandles({ symbol: "ETHUSD", tf: "15m", from: now - 12 * 86400, to: now, isDefaultRange: false });
    expect(fake.historyQueries.length).toBe(3);
    for (const q of fake.historyQueries) {
      expect(q.resolution).toBe("15m");
      expect(q.to - q.from).toBeLessThanOrEqual(TF_CONFIG["15m"].maxWindow);
    }
    expect(r.candles.length).toBeGreaterThan(1000);
  });
});

describe("ChainlinkProvider stream", () => {
  let stops: (() => void)[] = [];
  afterEach(() => {
    stops.forEach((s) => s());
    stops = [];
  });

  it.each<Framing>(["ndjson", "concat", "split"])("parses ticks with %s framing", async (framing) => {
    fake.framing = framing;
    const r = await watch(provider(), ["BTCUSD", "ETHUSD"], (s) => new Set(s.ticks.map((t) => t.symbol)).size === 2 && s.ticks.length >= 6);
    stops.push(r.stop);
    expect(r.statuses[0]).toBe("live");
    expect(new Set(r.ticks.map((t) => t.symbol))).toEqual(new Set(["BTCUSD", "ETHUSD"]));
    const btc = r.ticks.find((t) => t.symbol === "BTCUSD")!;
    expect(btc.price).toBeGreaterThan(1000);
    expect(btc.price).toBeLessThan(1e7);
  });

  it("reconnects after the upstream drops the connection", async () => {
    const p = provider();
    const r1 = await watch(p, ["BTCUSD"], (s) => s.ticks.length > 0);
    stops.push(r1.stop);
    const streams = fake.counts.streams;
    const statuses = r1.statuses;
    fake.dropStreams();
    const deadline = Date.now() + 3000;
    while (fake.counts.streams === streams && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
    expect(fake.counts.streams).toBe(streams + 1);
    expect(statuses).toContain("reconnecting");
  });

  it("recycles a connection that goes silent (watchdog)", async () => {
    const p = provider();
    const r = await watch(p, ["BTCUSD"], (s) => s.ticks.length > 0);
    stops.push(r.stop);
    const streams = fake.counts.streams;
    fake.stallStreams = true;
    await new Promise((res) => setTimeout(res, 700)); // > watchdogMs (400)
    fake.stallStreams = false;
    const deadline = Date.now() + 2000;
    while (fake.counts.streams === streams && Date.now() < deadline) await new Promise((res) => setTimeout(res, 20));
    expect(fake.counts.streams).toBeGreaterThan(streams);
  });

  it("reports stale when heartbeats arrive but no ticks", async () => {
    fake.tickMs = 60_000;
    const r = await watch(provider(), ["BTCUSD"], (s) => s.statuses.includes("stale"));
    stops.push(r.stop);
    expect(r.statuses).toEqual(["live", "stale"]);
  });

  it("stops cleanly", async () => {
    const r = await watch(provider(), ["BTCUSD"], (s) => s.ticks.length > 0);
    r.stop();
    const n = r.ticks.length;
    await new Promise((res) => setTimeout(res, 200));
    expect(r.ticks.length).toBe(n);
  });
});

describe("chainlinkConfigFromEnv", () => {
  it("requires all settings and names the missing ones", () => {
    expect(() => chainlinkConfigFromEnv({ CHAINLINK_API_BASE: "https://x" })).toThrow(/CHAINLINK_USER_ID, CHAINLINK_API_KEY/);
    expect(() => chainlinkConfigFromEnv({ CHAINLINK_API_BASE: "ftp://x", CHAINLINK_USER_ID: "u", CHAINLINK_API_KEY: "k" })).toThrow(/http/);
    expect(chainlinkConfigFromEnv({ CHAINLINK_API_BASE: "https://x/", CHAINLINK_USER_ID: " u ", CHAINLINK_API_KEY: "k" })).toEqual({ baseUrl: "https://x", userId: "u", apiKey: "k" });
  });
});
