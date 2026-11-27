import { describe, expect, it } from "vitest";
import { parseLastView, serializeLastView } from "@/lib/last-view";

describe("last view cookie", () => {
  it("round-trips symbol, timeframe and TWAP mode", () => {
    for (const twap of ["off", "session", 20, 50] as const) {
      expect(parseLastView(serializeLastView("ETH/USD", "4h", twap))).toEqual({ symbol: "ETH/USD", tf: "4h", twap });
    }
  });

  it("reads the older symbol|tf form with the default mode", () => {
    expect(parseLastView("BTCUSD|15m")).toEqual({ symbol: "BTCUSD", tf: "15m", twap: "session" });
  });

  it("falls back to the default mode when the mode is invalid", () => {
    expect(parseLastView("BTCUSD|1h|bogus")?.twap).toBe("session");
  });

  it("rejects a bad timeframe or empty value", () => {
    expect(parseLastView("BTCUSD|2h|off")).toBeNull();
    expect(parseLastView(undefined)).toBeNull();
    expect(parseLastView("|1h")).toBeNull();
  });
});
