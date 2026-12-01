import { describe, expect, it } from "vitest";
import type { Candle } from "@/lib/providers/types";
import {
  computeTwap,
  isClosedBar,
  parseTwapMode,
  serializeTwapMode,
  sessionAnchor,
  TWAP_MODES,
  TwapTracker,
  typicalPrice,
  type TwapCandle,
  type TwapConfig,
} from "@/lib/twap";

const H = 3600;
const DAY = 86_400;
const day0 = Date.UTC(2026, 10, 24) / 1000; // Tuesday 24 Nov 2026, 00:00 UTC

const bar = (time: number, close: number, spread = 1): Candle => ({ time, open: close, high: close + spread, low: close - spread, close });
const flat = (time: number, price: number): Candle => ({ time, open: price, high: price, low: price, close: price });

/** The TWAP line values (candle closes), as before candles: the regression check for §5. */
const line = (candles: Candle[], cfg: TwapConfig) => computeTwap(candles, cfg).map(({ time, close }) => ({ time, value: close }));
const pt = (c: TwapCandle | null) => (c ? { time: c.time, value: c.close } : null);

const session1h: TwapConfig = { mode: "session", tf: "1h", skipClosedBars: false };
const rolling = (n: 20 | 50, skipClosedBars = false): TwapConfig => ({ mode: n, tf: "1h", skipClosedBars });

describe("basics", () => {
  it("typical price is (h + l + c) / 3", () => {
    expect(typicalPrice({ time: 0, open: 1, high: 12, low: 6, close: 9 })).toBe(9);
  });

  it("detects closed (flat) bars", () => {
    expect(isClosedBar(flat(0, 5))).toBe(true);
    expect(isClosedBar(bar(0, 5))).toBe(false);
  });

  it("round-trips modes and rejects junk", () => {
    for (const m of TWAP_MODES) expect(parseTwapMode(serializeTwapMode(m))).toBe(m);
    expect(parseTwapMode("21")).toBeNull();
    expect(parseTwapMode(undefined)).toBeNull();
    expect(parseTwapMode(20)).toBeNull();
  });
});

describe("sessionAnchor", () => {
  it("is 00:00 UTC for intraday timeframes", () => {
    expect(sessionAnchor(day0 + 13 * H + 5, "1h")).toBe(day0);
    expect(sessionAnchor(day0 + 13 * H, "5m")).toBe(day0);
    expect(sessionAnchor(day0 + DAY - 1, "15m")).toBe(day0);
  });

  it("is Monday 00:00 UTC for 4H", () => {
    const monday = day0 - DAY; // Mon 23 Nov 2026
    expect(new Date(monday * 1000).getUTCDay()).toBe(1);
    expect(sessionAnchor(day0 + 8 * H, "4h")).toBe(monday);
    // Sunday 23:59 belongs to the week that started the previous Monday.
    const sunday = monday + 6 * DAY + 23 * H + 59 * 60;
    expect(sessionAnchor(sunday, "4h")).toBe(monday);
    expect(sessionAnchor(monday + 7 * DAY, "4h")).toBe(monday + 7 * DAY);
  });
});

describe("session TWAP", () => {
  it("is the running mean of typical prices and resets at the anchor", () => {
    const candles = [bar(day0, 10), bar(day0 + H, 20), bar(day0 + 2 * H, 30), bar(day0 + DAY, 100), bar(day0 + DAY + H, 200)];
    expect(line(candles, session1h)).toEqual([
      { time: day0, value: 10 },
      { time: day0 + H, value: 15 },
      { time: day0 + 2 * H, value: 20 },
      { time: day0 + DAY, value: 100 },
      { time: day0 + DAY + H, value: 150 },
    ]);
  });

  it("draws nothing for a first session whose start isn't loaded", () => {
    const candles = [bar(day0 + 5 * H, 10), bar(day0 + 6 * H, 20), bar(day0 + DAY, 30), bar(day0 + DAY + H, 50)];
    expect(line(candles, session1h)).toEqual([
      { time: day0 + DAY, value: 30 },
      { time: day0 + DAY + H, value: 40 },
    ]);
  });

  it("uses 4H weekly sessions", () => {
    const monday = day0 - DAY;
    const candles = [bar(monday, 10), bar(monday + 4 * H, 20), bar(monday + 2 * DAY, 30), bar(monday + 7 * DAY, 90)];
    expect(line(candles, { mode: "session", tf: "4h", skipClosedBars: false }).map((p) => p.value)).toEqual([10, 15, 20, 90]);
  });

  it("skips closed bars for forex/equities but counts them for crypto", () => {
    const candles = [flat(day0, 50), flat(day0 + H, 50), bar(day0 + 2 * H, 10), bar(day0 + 3 * H, 20)];
    expect(line(candles, { ...session1h, skipClosedBars: true })).toEqual([
      { time: day0 + 2 * H, value: 10 },
      { time: day0 + 3 * H, value: 15 },
    ]);
    expect(line(candles, session1h).map((p) => p.value)).toEqual([50, 50, 110 / 3, 32.5]);
  });

  it("gives no points for an all-closed session", () => {
    const candles = [flat(day0, 5), flat(day0 + H, 5), flat(day0 + 2 * H, 5)];
    expect(line(candles, { ...session1h, skipClosedBars: true })).toEqual([]);
  });

  it("leading closed bars still mark the session start as loaded", () => {
    const candles = [flat(day0, 5), bar(day0 + 14 * H, 10)];
    expect(line(candles, { ...session1h, skipClosedBars: true })).toEqual([{ time: day0 + 14 * H, value: 10 }]);
  });
});

describe("rolling TWAP", () => {
  it("starts at the Nth bar with the mean of the last N", () => {
    const candles = Array.from({ length: 25 }, (_, i) => bar(day0 + i * H, i + 1));
    const points = line(candles, rolling(20));
    expect(points).toHaveLength(6);
    expect(points[0]).toEqual({ time: day0 + 19 * H, value: 10.5 }); // mean of 1..20
    expect(points.at(-1)).toEqual({ time: day0 + 24 * H, value: 15.5 }); // mean of 6..25
  });

  it("doesn't let closed bars fill the window", () => {
    const candles = [
      ...Array.from({ length: 19 }, (_, i) => bar(day0 + i * H, 10)),
      ...Array.from({ length: 5 }, (_, i) => flat(day0 + (19 + i) * H, 99)),
      bar(day0 + 24 * H, 30),
    ];
    expect(line(candles, rolling(20, true))).toEqual([{ time: day0 + 24 * H, value: (19 * 10 + 30) / 20 }]);
  });

  it("doesn't reset at session boundaries", () => {
    const candles = Array.from({ length: 30 }, (_, i) => bar(day0 + 20 * H + i * H, 1));
    expect(line(candles, rolling(20))).toHaveLength(11);
  });
});

describe("TwapTracker (live)", () => {
  const history = [bar(day0, 10), bar(day0 + H, 20)];

  it("recomputes the forming bar on a same-time update", () => {
    const t = new TwapTracker(session1h, history);
    expect(pt(t.update(bar(day0 + H, 40)))).toEqual({ time: day0 + H, value: 25 });
    expect(pt(t.update(bar(day0 + H, 30)))).toEqual({ time: day0 + H, value: 20 });
  });

  it("commits the forming bar when a newer one starts", () => {
    const t = new TwapTracker(session1h, history);
    t.update(bar(day0 + H, 50)); // final value of the 01:00 bar
    expect(pt(t.update(bar(day0 + 2 * H, 30)))).toEqual({ time: day0 + 2 * H, value: 30 }); // (10 + 50 + 30) / 3
  });

  it("ignores bars older than the forming bar", () => {
    const t = new TwapTracker(session1h, history);
    expect(pt(t.update(bar(day0, 999)))).toBeNull();
    expect(pt(t.update(bar(day0 + H, 20)))).toEqual({ time: day0 + H, value: 15 });
  });

  it("resets when the forming bar crosses into a new session", () => {
    // History starts mid-session, so it has no points until the next anchor.
    const t = new TwapTracker(session1h, [bar(day0 + 22 * H, 10), bar(day0 + 23 * H, 10)]);
    expect(pt(t.update(bar(day0 + 23 * H, 12)))).toBeNull();
    expect(pt(t.update(bar(day0 + DAY, 70)))).toEqual({ time: day0 + DAY, value: 70 });
  });

  it("matches computeTwap when fed bar by bar with intermediate updates", () => {
    // Seeded LCG so the test is deterministic.
    let seed = 42;
    const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
    for (const cfg of [session1h, rolling(20), rolling(50, true), { ...session1h, skipClosedBars: true }]) {
      const candles: Candle[] = [];
      let price = 100;
      for (let i = 0; i < 400; i++) {
        price *= 1 + (rand() - 0.5) * 0.02;
        candles.push(rand() < 0.15 ? flat(day0 + 3 * H + i * H, price) : bar(day0 + 3 * H + i * H, price, rand() * 2));
      }
      const expected = computeTwap(candles, cfg);

      const t = new TwapTracker(cfg);
      const live = new Map<number, TwapCandle>();
      for (const c of candles) {
        // A few partial versions of the bar first, as live ticks would produce.
        for (let k = 0; k < 3; k++) t.update({ ...c, high: c.close, low: c.close, close: c.close * (1 + (rand() - 0.5) * 0.01) });
        const p = t.update(c);
        if (p) live.set(p.time, p);
        else live.delete(c.time);
      }
      expect([...live.values()]).toEqual(expected);
    }
  });
});

describe("TWAP candles", () => {
  const ohlc = (time: number, open: number, high: number, low: number, close: number): Candle => ({ time, open, high, low, close });

  it("first session bar opens at its open; the next opens at the previous close", () => {
    const [a, b] = computeTwap([ohlc(day0, 8, 12, 6, 9), ohlc(day0 + H, 9, 15, 9, 12)], session1h);
    expect(a).toEqual({ time: day0, open: 8, high: 12, low: 6, close: 9 }); // n = 0: f(x) = x
    expect(b.open).toBe(a.close);
    expect(b.close).toBe((9 + 12) / 2);
  });

  it("matches a hand-computed candle", () => {
    // Two bars with typical price 15 each → S = 30, n = 2, previous close 15.
    const c = computeTwap([bar(day0, 15), bar(day0 + H, 15), ohlc(day0 + 2 * H, 20, 40, 10, 30)], session1h).at(-1)!;
    expect(c.open).toBe(15);
    expect(c.close).toBeCloseTo((30 + 80 / 3) / 3, 12); // 18.89
    expect(c.high).toBeCloseTo(70 / 3, 12); // f(40) = 23.33
    expect(c.low).toBeCloseTo(40 / 3, 12); // f(10) = 13.33
  });

  it("widens high/low to contain open after a gap", () => {
    // Previous TWAP 10, then a bar entirely above it: f(low) > open.
    const c = computeTwap([bar(day0, 10, 0), ohlc(day0 + H, 50, 52, 48, 51)], session1h).at(-1)!;
    expect(c.open).toBe(10);
    expect(c.low).toBe(10);
    expect(c.high).toBeCloseTo((10 + 52) / 2, 12);
  });

  it("breaks the open link at a session reset", () => {
    const c = computeTwap([bar(day0, 10), ohlc(day0 + DAY, 70, 75, 65, 72)], session1h).at(-1)!;
    expect(c.open).toBe(70);
  });

  it("rolling: first candle opens at f(open), later ones at the previous close, across closed bars", () => {
    const candles = [
      ...Array.from({ length: 20 }, (_, i) => bar(day0 + i * H, 10 + i)),
      flat(day0 + 20 * H, 99),
      bar(day0 + 21 * H, 40),
    ];
    const cs = computeTwap(candles, rolling(20, true));
    const window19 = Array.from({ length: 19 }, (_, i) => 10 + i).reduce((a, b) => a + b, 0);
    expect(cs[0].open).toBeCloseTo((window19 + candles[19].open) / 20, 12);
    expect(cs).toHaveLength(2); // the flat bar has no candle
    expect(cs[1].open).toBe(cs[0].close);
  });

  it("recomputes the whole forming candle on a same-time update", () => {
    const t = new TwapTracker(session1h, [bar(day0, 10)]);
    const a = t.update(ohlc(day0 + H, 10, 12, 9, 11))!;
    const b = t.update(ohlc(day0 + H, 10, 30, 9, 25))!;
    expect(b.open).toBe(a.open);
    expect(b.close).toBeGreaterThan(a.close);
    expect(b.high).toBeGreaterThan(a.high);
  });

  it("always produces valid OHLC", () => {
    let seed = 7;
    const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
    const candles: Candle[] = [];
    let price = 100;
    for (let i = 0; i < 600; i++) {
      const open = price * (1 + (rand() - 0.5) * 0.05); // gaps
      const close = open * (1 + (rand() - 0.5) * 0.03);
      const high = Math.max(open, close) * (1 + rand() * 0.01);
      const low = Math.min(open, close) * (1 - rand() * 0.01);
      candles.push(rand() < 0.1 ? flat(day0 + i * H, close) : ohlc(day0 + i * H, open, high, low, close));
      price = close;
    }
    for (const cfg of [session1h, rolling(20), rolling(50, true), { mode: "session", tf: "4h", skipClosedBars: true } as TwapConfig]) {
      for (const c of computeTwap(candles, cfg)) {
        expect(c.low).toBeLessThanOrEqual(Math.min(c.open, c.close));
        expect(c.high).toBeGreaterThanOrEqual(Math.max(c.open, c.close));
      }
    }
  });
});
