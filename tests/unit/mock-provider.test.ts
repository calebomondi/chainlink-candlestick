import { afterEach, describe, expect, it, vi } from "vitest";
import { ProviderError } from "@/lib/providers/types";
import { isMarketOpen, lastOpenMinute, MOCK_DATA_START, MOCK_SYMBOLS, mockHistoryRows, mockPrice, MockProvider } from "@/lib/providers/mock";
import { TF_CONFIG, TIMEFRAMES } from "@/lib/timeframes";
import { providerNameFromEnv } from "@/lib/providers";

// Wednesday 2025-06-11 15:07:30 UTC: every mock market is open.
const NOW = Date.UTC(2025, 5, 11, 15, 7, 30);
const nowSec = NOW / 1000;
const provider = () => new MockProvider({ now: () => NOW });

describe("mock price path", () => {
  it("is deterministic", () => {
    const btc = MOCK_SYMBOLS[0];
    expect(mockPrice(btc, nowSec)).toBe(mockPrice(btc, nowSec));
  });

  it("stays near each symbol's starting level", () => {
    for (const sym of MOCK_SYMBOLS) {
      const p = mockPrice(sym, nowSec);
      expect(p / sym.price).toBeGreaterThan(0.3);
      expect(p / sym.price).toBeLessThan(3);
    }
  });
});

const at = (iso: string) => Date.parse(iso) / 1000;

describe("market hours", () => {
  it("crypto is always open", () => expect(isMarketOpen("crypto", at("2025-06-14T03:00:00Z"))).toBe(true));
  it("forex closes Friday 22:00 to Sunday 22:00 UTC", () => {
    expect(isMarketOpen("forex", at("2025-06-13T21:59:00Z"))).toBe(true);
    expect(isMarketOpen("forex", at("2025-06-13T22:00:00Z"))).toBe(false);
    expect(isMarketOpen("forex", at("2025-06-14T12:00:00Z"))).toBe(false);
    expect(isMarketOpen("forex", at("2025-06-15T22:00:00Z"))).toBe(true);
  });
  it("equities trade 13:30 to 20:00 UTC on weekdays", () => {
    expect(isMarketOpen("equities", at("2025-06-11T13:29:00Z"))).toBe(false);
    expect(isMarketOpen("equities", at("2025-06-11T13:30:00Z"))).toBe(true);
    expect(isMarketOpen("equities", at("2025-06-11T20:00:00Z"))).toBe(false);
    expect(isMarketOpen("equities", at("2025-06-14T15:00:00Z"))).toBe(false);
  });
});

describe("mockHistoryRows (upstream shape)", () => {
  it("returns 1e18-scaled rows, newest first", () => {
    const rows = mockHistoryRows("ETHUSD", "5m", nowSec - 3600, nowSec, nowSec);
    expect(rows.length).toBeGreaterThan(1);
    expect(rows[0][0]).toBeGreaterThan(rows[1][0]);
    expect(rows[0][1]).toBeGreaterThan(1e20);
  });

  it("enforces the per-request window limit", () => {
    for (const tf of TIMEFRAMES) {
      const max = TF_CONFIG[tf].maxWindow;
      expect(() => mockHistoryRows("BTCUSD", tf, nowSec - max, nowSec, nowSec)).not.toThrow();
      expect(() => mockHistoryRows("BTCUSD", tf, nowSec - max - 1, nowSec, nowSec)).toThrow(/Window exceeds/);
    }
  });

  it("rejects unknown symbols with a 404 ProviderError", () => {
    try {
      mockHistoryRows("NOPE", "5m", 0, 1, nowSec);
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(ProviderError);
      expect((err as ProviderError).status).toBe(404);
    }
  });
});

describe("MockProvider", () => {
  it("lists groups and symbols", async () => {
    const p = provider();
    expect(await p.groups()).toEqual(["crypto", "forex", "equities"]);
    expect((await p.symbols()).length).toBe(MOCK_SYMBOLS.length);
    expect((await p.symbols("forex")).map((s) => s.symbol)).toEqual(["EURUSD", "USDJPY"]);
  });

  it("returns ascending, aligned, valid bars inside [from, to] for every timeframe", async () => {
    const p = provider();
    for (const tf of TIMEFRAMES) {
      const { seconds, initialLoad } = TF_CONFIG[tf];
      const from = nowSec - initialLoad;
      const bars = await p.history("BTCUSD", tf, from, nowSec);
      expect(bars.length).toBeGreaterThan(100);
      bars.forEach((b, i) => {
        expect(b.time % seconds).toBe(0);
        expect(b.time).toBeGreaterThanOrEqual(from);
        expect(b.time).toBeLessThanOrEqual(nowSec);
        expect(b.high).toBeGreaterThanOrEqual(Math.max(b.open, b.close));
        expect(b.low).toBeLessThanOrEqual(Math.min(b.open, b.close));
        if (i > 0) expect(b.time).toBe(bars[i - 1].time + seconds); // crypto: no gaps
      });
    }
  });

  it("is identical across calls and consistent across timeframes", async () => {
    const p = provider();
    const h1 = await p.history("ETHUSD", "1h", nowSec - 86400, nowSec);
    expect(await p.history("ETHUSD", "1h", nowSec - 86400, nowSec)).toEqual(h1);
    const m15 = await p.history("ETHUSD", "15m", h1[5].time, h1[5].time + 3599);
    expect(m15).toHaveLength(4);
    expect(m15[0].open).toBe(h1[5].open);
    expect(m15[3].close).toBe(h1[5].close);
  });

  it("returns closed hours as flat bars at the last traded price, like the real API", async () => {
    const sat = Date.UTC(2025, 5, 14, 12) / 1000;
    const p = new MockProvider({ now: () => sat * 1000 });
    const bars = await p.history("EURUSD", "1h", sat - 2 * 86400, sat);
    const friday21 = Date.UTC(2025, 5, 13, 21) / 1000;
    const lastTraded = bars.find((b) => b.time === friday21)!;
    const closed = bars.filter((b) => b.time > friday21);
    expect(bars.at(-1)!.time).toBe(sat); // no gaps: every hour has a bar
    expect(closed.length).toBe(15); // Fri 22:00 … Sat 12:00 inclusive
    for (const b of closed) expect(b).toEqual({ time: b.time, open: lastTraded.close, high: lastTraded.close, low: lastTraded.close, close: lastTraded.close });
  });

  it("lastOpenMinute finds the last traded minute", () => {
    expect(lastOpenMinute("crypto", at("2025-06-14T03:00:30Z"))).toBe(at("2025-06-14T03:00:00Z"));
    expect(lastOpenMinute("forex", at("2025-06-14T12:00:00Z"))).toBe(at("2025-06-13T21:59:00Z"));
    expect(lastOpenMinute("forex", at("2025-06-15T21:59:00Z"))).toBe(at("2025-06-13T21:59:00Z"));
    expect(lastOpenMinute("equities", at("2025-06-11T13:00:00Z"))).toBe(at("2025-06-10T19:59:00Z")); // before Wed open
    expect(lastOpenMinute("equities", at("2025-06-11T22:00:00Z"))).toBe(at("2025-06-11T19:59:00Z"));
    expect(lastOpenMinute("equities", at("2025-06-16T09:00:00Z"))).toBe(at("2025-06-13T19:59:00Z")); // Monday pre-open → Friday
  });

  it("has no data before MOCK_DATA_START", async () => {
    const p = provider();
    expect(await p.history("BTCUSD", "4h", MOCK_DATA_START - 86400, MOCK_DATA_START - 1)).toEqual([]);
  });

  describe("subscribe", () => {
    afterEach(() => vi.useRealTimers());

    it("reports live, ticks every interval, and stops on unsubscribe", async () => {
      vi.useFakeTimers({ now: NOW });
      const p = new MockProvider();
      const ticks: { symbol: string; price: number; time: number }[] = [];
      const statuses: string[] = [];
      const stop = p.subscribe(["BTCUSD", "AAPL", "BTCUSD"], (t) => ticks.push(t), (s) => statuses.push(s));

      await vi.advanceTimersByTimeAsync(0);
      expect(statuses).toEqual(["live"]);
      expect(ticks.map((t) => t.symbol)).toEqual(["BTCUSD", "AAPL"]);

      await vi.advanceTimersByTimeAsync(2000);
      expect(ticks).toHaveLength(6);
      expect(ticks[0].price).toBeCloseTo(mockPrice(MOCK_SYMBOLS[0], Math.floor(nowSec)), 6);

      stop();
      await vi.advanceTimersByTimeAsync(5000);
      expect(ticks).toHaveLength(6);
    });

    it("keeps ticking the frozen price while the market is closed", async () => {
      vi.useFakeTimers({ now: Date.UTC(2025, 5, 14, 12) });
      const ticks: { price: number }[] = [];
      const stop = new MockProvider().subscribe(["AAPL"], (t) => ticks.push(t), () => {});
      await vi.advanceTimersByTimeAsync(3000);
      stop();
      expect(ticks.length).toBeGreaterThanOrEqual(3);
      const aapl = MOCK_SYMBOLS.find((s) => s.symbol === "AAPL")!;
      const frozen = mockPrice(aapl, at("2025-06-13T19:59:00Z"));
      for (const t of ticks) expect(t.price).toBeCloseTo(frozen, 9);
    });

    it("rejects unknown symbols", () => {
      expect(() => new MockProvider().subscribe(["NOPE"], () => {}, () => {})).toThrow(ProviderError);
    });
  });
});

describe("providerNameFromEnv", () => {
  it("defaults to mock and validates", () => {
    expect(providerNameFromEnv({})).toBe("mock");
    expect(providerNameFromEnv({ PRICE_PROVIDER: " Chainlink " })).toBe("chainlink");
    expect(() => providerNameFromEnv({ PRICE_PROVIDER: "foo" })).toThrow();
  });
});
