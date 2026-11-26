import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET as candlesGET } from "@/app/api/candles/route";
import { GET as groupsGET } from "@/app/api/groups/route";
import { GET as symbolsGET } from "@/app/api/symbols/route";
import { ProviderError } from "@/lib/providers/types";
import { getProvider } from "@/lib/providers";
import { clearCandlesCache } from "@/lib/server/candles";

const req = (path: string) => new NextRequest(new URL(path, "http://localhost"));

beforeEach(() => {
  clearCandlesCache();
  vi.restoreAllMocks();
});

describe("API routes (mock provider)", () => {
  it("GET /api/groups", async () => {
    const res = await groupsGET();
    expect(await res.json()).toEqual({ groups: ["crypto", "forex", "equities"] });
  });

  it("GET /api/symbols filters by group", async () => {
    const all = await (await symbolsGET(req("/api/symbols"))).json();
    expect(all.symbols.length).toBe(8);
    const fx = await (await symbolsGET(req("/api/symbols?group=forex"))).json();
    expect(fx.symbols.map((s: { symbol: string }) => s.symbol)).toEqual(["EURUSD", "USDJPY"]);
  });

  it("GET /api/candles returns the initial load by default", async () => {
    const res = await candlesGET(req("/api/candles?symbol=BTCUSD&tf=4h"));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = await res.json();
    expect(body.symbol).toBe("BTCUSD");
    expect(body.candles.length).toBeGreaterThan(500);
    expect(body.hasMore).toBe(true);
  });

  it("validates input", async () => {
    expect((await candlesGET(req("/api/candles?symbol=BTCUSD&tf=1d"))).status).toBe(400);
    expect((await candlesGET(req("/api/candles?symbol=NOPE&tf=5m"))).status).toBe(404);
    expect((await candlesGET(req("/api/candles?symbol=BTCUSD&tf=5m&from=abc"))).status).toBe(400);
    expect((await candlesGET(req("/api/candles?symbol=BTCUSD&tf=5m&from=200&to=100"))).status).toBe(400);
    const tooBig = await candlesGET(req("/api/candles?symbol=BTCUSD&tf=5m&from=0&to=3000000"));
    expect(tooBig.status).toBe(400);
    expect((await tooBig.json()).error).toBe("range_too_large");
  });

  it.each([
    [new ProviderError(401, "unauthorized", "x"), 502],
    [new ProviderError(503, "upstream_error", "x"), 502],
    [new ProviderError(404, "unknown_symbol", "x"), 404],
    [new ProviderError(400, "bad_request", "x"), 400],
    [new Error("kaboom"), 500],
  ])("maps upstream %s to %i", async (err, status) => {
    vi.spyOn(getProvider(), "history").mockRejectedValue(err);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await candlesGET(req("/api/candles?symbol=ETHUSD&tf=15m&from=1750000000&to=1750003600"));
    expect(res.status).toBe(status);
    if (status === 502) expect(res.headers.get("retry-after")).toBe("5");
  });
});
