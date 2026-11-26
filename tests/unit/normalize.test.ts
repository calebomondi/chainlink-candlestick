import { describe, expect, it } from "vitest";
import { mergeCandles, normalizeRows, normalizeStreamMessage, scalePrice, toUnixSeconds, zipSymbolInfo } from "@/lib/normalize";

// Rows from the docs sample (newest first).
const DOC_ROWS = [
  [1746158460, 1.8483674e21, 1.8498753129131415e21, 1.8468008021426886e21, 1.84685e21, 0],
  [1746158400, 1.848602513e21, 1.848875387e21, 1.848243519e21, 1.848515087189567e21, 0],
  [1746158340, 1.8481267e21, 1.8490380305e21, 1.8475677870725296e21, 1.8490380305e21, 0],
];

describe("normalizeRows", () => {
  it("scales by 1e18 and sorts ascending", () => {
    const c = normalizeRows(DOC_ROWS);
    expect(c.map((x) => x.time)).toEqual([1746158340, 1746158400, 1746158460]);
    expect(c[2].open).toBeCloseTo(1848.3674, 10);
    expect(c[2].close).toBeCloseTo(1846.85, 10);
  });

  it("dedupes by time, keeping the later row", () => {
    const c = normalizeRows([
      [60, 1e18, 1e18, 1e18, 1e18, 0],
      [60, 2e18, 2e18, 2e18, 2e18, 0],
    ]);
    expect(c).toEqual([{ time: 60, open: 2, high: 2, low: 2, close: 2 }]);
  });

  it("handles empty and malformed input", () => {
    expect(normalizeRows([])).toEqual([]);
    expect(normalizeRows(undefined)).toEqual([]);
    expect(normalizeRows([[1, 2], "x", [60, "nope", 1, 1, 1, 0], [120, 1e18, 1e18, 1e18, 1e18]])).toEqual([
      { time: 120, open: 1, high: 1, low: 1, close: 1 },
    ]);
  });

  it("accepts numeric strings", () => {
    expect(normalizeRows([["60", "1e18", "2e18", "5e17", "1.5e18", "0"]])).toEqual([{ time: 60, open: 1, high: 2, low: 0.5, close: 1.5 }]);
  });
});

describe("helpers", () => {
  it("scalePrice", () => {
    expect(scalePrice(1.08e18)).toBeCloseTo(1.08, 12);
    expect(scalePrice(null)).toBeNaN();
  });

  it("toUnixSeconds converts millisecond timestamps", () => {
    expect(toUnixSeconds(1748525526)).toBe(1748525526);
    expect(toUnixSeconds(1748525526123)).toBeCloseTo(1748525526.123, 3);
  });

  it("mergeCandles prefers newer bars on overlap", () => {
    const a = [{ time: 1, open: 1, high: 1, low: 1, close: 1 }, { time: 2, open: 1, high: 1, low: 1, close: 1 }];
    const b = [{ time: 2, open: 9, high: 9, low: 9, close: 9 }, { time: 3, open: 3, high: 3, low: 3, close: 3 }];
    expect(mergeCandles(a, b).map((c) => [c.time, c.close])).toEqual([[1, 1], [2, 9], [3, 3]]);
  });
});

describe("zipSymbolInfo", () => {
  it("zips parallel arrays", () => {
    const raw = { symbol: ["ETHUSD", "BTCUSD"], currency: ["USD", "USD"], "base-currency": ["ETH", "BTC"] };
    expect(zipSymbolInfo(raw, "crypto")).toEqual([
      { symbol: "ETHUSD", base: "ETH", quote: "USD", group: "crypto" },
      { symbol: "BTCUSD", base: "BTC", quote: "USD", group: "crypto" },
    ]);
  });

  it("tolerates short or missing arrays", () => {
    expect(zipSymbolInfo({ symbol: ["A", "", 3] }, "g")).toEqual([{ symbol: "A", base: "", quote: "", group: "g" }]);
    expect(zipSymbolInfo({}, "g")).toEqual([]);
  });
});

describe("normalizeStreamMessage", () => {
  it("parses the documented tick", () => {
    const msg = { f: "t", i: "ETHUSD", fid: "0xabc", p: 2.68312e21, t: 1748525526, s: 1 };
    const out = normalizeStreamMessage(msg);
    expect(out?.type).toBe("tick");
    if (out?.type !== "tick") return;
    expect(out.tick.symbol).toBe("ETHUSD");
    expect(out.tick.price).toBeCloseTo(2683.12, 10);
    expect(out.tick.time).toBe(1748525526);
  });

  it("parses heartbeats", () => {
    expect(normalizeStreamMessage({ heartbeat: 1748525528 })).toEqual({ type: "heartbeat", time: 1748525528 });
  });

  it("ignores anything else", () => {
    expect(normalizeStreamMessage(null)).toBeNull();
    expect(normalizeStreamMessage({ f: "q", i: "X", p: 1, t: 1 })).toBeNull();
    expect(normalizeStreamMessage({ f: "t", i: "X", p: "bad", t: 1 })).toBeNull();
  });
});
