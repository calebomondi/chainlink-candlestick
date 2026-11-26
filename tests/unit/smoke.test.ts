import { describe, expect, it } from "vitest";
import { isTimeframe, TIMEFRAMES } from "@/lib/timeframes";

describe("toolchain smoke test", () => {
  it("resolves the @/ alias and runs", () => {
    expect(TIMEFRAMES).toEqual(["5m", "15m", "1h", "4h"]);
    expect(isTimeframe("15m")).toBe(true);
    expect(isTimeframe("1d")).toBe(false);
  });
});
