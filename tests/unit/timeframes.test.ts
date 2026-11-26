import { describe, expect, it } from "vitest";
import { bucketStart, isTimeframe, TF_CONFIG, TIMEFRAMES } from "@/lib/timeframes";

describe("timeframes", () => {
  it("matches the PLAN.md §1 table", () => {
    expect(TIMEFRAMES).toEqual(["5m", "15m", "1h", "4h"]);
    expect(TF_CONFIG["5m"]).toMatchObject({ resolution: "5m", seconds: 300, maxWindow: 5 * 86400 });
    expect(TF_CONFIG["15m"]).toMatchObject({ resolution: "15m", seconds: 900, maxWindow: 5 * 86400 });
    expect(TF_CONFIG["1h"]).toMatchObject({ label: "1H", seconds: 3600, maxWindow: 90 * 86400 });
    expect(TF_CONFIG["4h"]).toMatchObject({ label: "4H", seconds: 14400, maxWindow: 180 * 86400 });
  });

  it("keeps the initial load and chunk window inside the upstream limit", () => {
    for (const tf of TIMEFRAMES) {
      const c = TF_CONFIG[tf];
      expect(c.chunkWindow).toBeLessThan(c.maxWindow);
      expect(c.initialLoad).toBeLessThanOrEqual(c.maxWindow);
    }
  });

  it("validates timeframe strings", () => {
    expect(isTimeframe("4h")).toBe(true);
    expect(isTimeframe("4H")).toBe(false);
    expect(isTimeframe(undefined)).toBe(false);
  });

  it("aligns buckets to the epoch by default", () => {
    const t = Date.UTC(2025, 5, 10, 13, 47, 12) / 1000;
    expect(bucketStart(t, 14400)).toBe(Date.UTC(2025, 5, 10, 12) / 1000);
    expect(bucketStart(t, 900)).toBe(Date.UTC(2025, 5, 10, 13, 45) / 1000);
    expect(bucketStart(t - 0.5, 300)).toBe(Date.UTC(2025, 5, 10, 13, 45) / 1000);
  });

  it("aligns buckets to an anchor when given one", () => {
    const anchor = Date.UTC(2025, 5, 10, 2) / 1000; // 4H bars at 02/06/10/… UTC
    const t = Date.UTC(2025, 5, 10, 13, 0) / 1000;
    expect(bucketStart(t, 14400, anchor)).toBe(Date.UTC(2025, 5, 10, 10) / 1000);
    expect(bucketStart(anchor - 1, 14400, anchor)).toBe(anchor - 14400);
  });
});
