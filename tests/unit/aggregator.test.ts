import { describe, expect, it } from "vitest";
import { LiveBarAggregator } from "@/lib/aggregator";

const H4 = 14400;
const t0 = Date.UTC(2025, 5, 10, 8) / 1000; // a 4H boundary

describe("LiveBarAggregator", () => {
  it("updates high/low/close within the same bucket", () => {
    const a = new LiveBarAggregator(300);
    a.push(100, t0);
    a.push(105, t0 + 10);
    expect(a.push(98, t0 + 299)).toEqual({ time: t0, open: 100, high: 105, low: 98, close: 98 });
  });

  it("starts a new bar on a new bucket", () => {
    const a = new LiveBarAggregator(300);
    a.push(100, t0);
    expect(a.push(101, t0 + 300)).toEqual({ time: t0 + 300, open: 101, high: 101, low: 101, close: 101 });
  });

  it("leaves skipped buckets empty", () => {
    const a = new LiveBarAggregator(300);
    a.push(100, t0);
    expect(a.push(110, t0 + 3 * 300 + 5)?.time).toBe(t0 + 900);
  });

  it("ignores late ticks from an older bucket", () => {
    const a = new LiveBarAggregator(300);
    a.push(100, t0 + 300);
    expect(a.push(50, t0 + 299)).toBeNull();
    expect(a.bar()?.low).toBe(100);
  });

  it("continues a seeded historical bar", () => {
    const a = new LiveBarAggregator(H4);
    a.seed({ time: t0, open: 10, high: 12, low: 9, close: 11 });
    expect(a.push(13, t0 + 7200)).toEqual({ time: t0, open: 10, high: 13, low: 9, close: 13 });
  });

  it("aligns 4H bars to 00/04/08… UTC by default", () => {
    const a = new LiveBarAggregator(H4);
    expect(a.push(1, Date.UTC(2025, 5, 10, 11, 59) / 1000)?.time).toBe(t0);
    expect(a.push(1, Date.UTC(2025, 5, 10, 12, 0) / 1000)?.time).toBe(t0 + H4);
  });

  it("follows upstream alignment when seeded with an off-epoch bar", () => {
    const anchor = Date.UTC(2025, 5, 10, 2) / 1000;
    const a = new LiveBarAggregator(H4);
    a.seed({ time: anchor, open: 1, high: 1, low: 1, close: 1 });
    expect(a.push(2, Date.UTC(2025, 5, 10, 9) / 1000)?.time).toBe(Date.UTC(2025, 5, 10, 6) / 1000);
  });

  it("reconciles only the current bar", () => {
    const a = new LiveBarAggregator(300);
    a.push(100, t0);
    expect(a.reconcile({ time: t0 - 300, open: 1, high: 1, low: 1, close: 1 })).toBe(false);
    expect(a.reconcile({ time: t0, open: 99, high: 101, low: 98, close: 100 })).toBe(true);
    expect(a.push(102, t0 + 1)).toEqual({ time: t0, open: 99, high: 102, low: 98, close: 102 });
  });

  it("ignores non-finite input", () => {
    const a = new LiveBarAggregator(300);
    expect(a.push(NaN, t0)).toBeNull();
    expect(a.bar()).toBeNull();
  });
});
