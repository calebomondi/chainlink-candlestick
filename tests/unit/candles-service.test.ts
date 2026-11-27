import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearCandlesCache, createCandlesService } from "@/lib/server/candles";
import { TtlLru, cachedLoader } from "@/lib/server/cache";
import { MockProvider } from "@/lib/providers/mock";
import { TF_CONFIG } from "@/lib/timeframes";
import { isClosedBar } from "@/lib/twap";

const NOW = Date.UTC(2025, 5, 11, 15, 7, 30); // Wednesday, all markets open
const nowSec = NOW / 1000;

function setup(now = NOW) {
  const provider = new MockProvider({ now: () => now });
  const spy = vi.spyOn(provider, "history");
  return { provider, spy, getCandles: createCandlesService(provider, () => now) };
}

/** A feed that leaves closed hours out instead of returning flat bars, to exercise empty windows. */
function setupOmittingClosed(now: number) {
  const provider = new MockProvider({ now: () => now });
  const history = provider.history.bind(provider);
  vi.spyOn(provider, "history").mockImplementation(async (...args) => (await history(...args)).filter((c) => !isClosedBar(c)));
  return { getCandles: createCandlesService(provider, () => now) };
}

beforeEach(() => clearCandlesCache());

describe("candles service", () => {
  it("chunks long ranges into legal windows and merges them", async () => {
    const { spy, getCandles } = setup();
    const span = 12 * 86400; // > 2 chunks of 5m data
    const r = await getCandles({ symbol: "BTCUSD", tf: "5m", from: nowSec - span, to: nowSec, isDefaultRange: false });
    expect(spy).toHaveBeenCalledTimes(3);
    for (const [, , from, to] of spy.mock.calls) expect(to - from).toBeLessThanOrEqual(TF_CONFIG["5m"].maxWindow);
    const times = r.candles.map((c) => c.time);
    expect(times).toEqual([...times].sort((a, b) => a - b));
    expect(new Set(times).size).toBe(times.length);
    expect(r.candles.length).toBe(span / 300); // from is mid-bar (15:07:30), so the first bar is 15:10
    expect(r.hasMore).toBe(true);
  });

  it("caches repeated requests and shares in-flight ones", async () => {
    const { spy, getCandles } = setup();
    const q = { symbol: "ETHUSD", tf: "1h" as const, from: nowSec - 86400, to: nowSec, isDefaultRange: true };
    await Promise.all([getCandles(q), getCandles(q)]);
    await getCandles(q);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("reports hasMore=false at the start of the data", async () => {
    const { getCandles } = setup();
    const to = 1_735_689_600 - 1; // just before MOCK_DATA_START
    const r = await getCandles({ symbol: "BTCUSD", tf: "15m", from: to - TF_CONFIG["15m"].chunkWindow, to, isDefaultRange: false });
    expect(r).toEqual({ candles: [], hasMore: false });
  });

  it("doesn't treat a short empty window (market closed) as the end of data", async () => {
    const monday = Date.UTC(2025, 5, 16, 6); // Monday 06:00 UTC, equities closed since Friday
    const { getCandles } = setupOmittingClosed(monday);
    const to = monday / 1000;
    const r = await getCandles({ symbol: "AAPL", tf: "5m", from: to - 86400, to, isDefaultRange: false });
    expect(r).toEqual({ candles: [], hasMore: true });
  });

  it("looks back a window when the default range is empty", async () => {
    const monday = Date.UTC(2025, 5, 16, 6);
    const { getCandles } = setupOmittingClosed(monday);
    const to = monday / 1000;
    const r = await getCandles({ symbol: "AAPL", tf: "5m", from: to - TF_CONFIG["5m"].initialLoad, to, isDefaultRange: true });
    expect(r.candles.length).toBeGreaterThan(0);
    expect(r.candles.at(-1)!.time).toBe(Date.UTC(2025, 5, 13, 19, 55) / 1000); // Friday's last bar
  });
});

describe("TtlLru / cachedLoader", () => {
  it("expires entries and evicts the least recently used", () => {
    let t = 0;
    const c = new TtlLru<number>(2, () => t);
    c.set("a", 1, 100);
    c.set("b", 2, 100);
    c.get("a");
    c.set("c", 3, 100); // evicts b
    expect(c.get("b")).toBeUndefined();
    expect(c.get("a")).toBe(1);
    t = 100;
    expect(c.get("a")).toBeUndefined();
  });

  it("doesn't cache failures", async () => {
    const load = cachedLoader(new TtlLru<number>(10), () => 1000);
    await expect(load("k", () => Promise.reject(new Error("boom")))).rejects.toThrow("boom");
    expect(await load("k", async () => 7)).toBe(7);
  });
});
