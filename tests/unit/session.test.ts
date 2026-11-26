import { describe, expect, it } from "vitest";
import { sessionOpen } from "@/lib/session";

const bar = (iso: string, open: number) => ({ time: Date.parse(iso) / 1000, open, high: open, low: open, close: open });

describe("sessionOpen", () => {
  const candles = [bar("2025-06-10T20:00:00Z", 1), bar("2025-06-11T00:00:00Z", 2), bar("2025-06-11T04:00:00Z", 3)];

  it("returns the first bar of the UTC day", () => {
    expect(sessionOpen(candles, Date.parse("2025-06-11T06:30:00Z") / 1000)?.open).toBe(2);
  });

  it("handles sessions that start mid-day (equities)", () => {
    const eq = [bar("2025-06-10T19:55:00Z", 1), bar("2025-06-11T13:30:00Z", 5), bar("2025-06-11T13:35:00Z", 6)];
    expect(sessionOpen(eq, Date.parse("2025-06-11T14:00:00Z") / 1000)?.open).toBe(5);
  });

  it("returns null when no bar is loaded for that day", () => {
    expect(sessionOpen(candles, Date.parse("2025-06-12T01:00:00Z") / 1000)).toBeNull();
    expect(sessionOpen([], 0)).toBeNull();
  });
});
