import type { NextRequest } from "next/server";
import { getProvider } from "@/lib/providers";
import { getCandlesService, MAX_SPAN_WINDOWS } from "@/lib/server/candles";
import { badRequest, errorResponse, json } from "@/lib/server/http";
import { isKnownSymbol } from "@/lib/server/symbols";
import { isTimeframe, TF_CONFIG } from "@/lib/timeframes";


function parseIntParam(value: string | null): number | null | undefined {
  if (value === null || value === "") return undefined;
  return /^\d+$/.test(value) ? Number(value) : null;
}

/** GET /api/candles?symbol=&tf=&from=&to= → { candles, hasMore } (PLAN.md §4.2). */
export async function GET(request: NextRequest) {
  try {
    const params = request.nextUrl.searchParams;
    const symbol = params.get("symbol") ?? "";
    const tf = params.get("tf");
    if (!isTimeframe(tf)) return badRequest("bad_timeframe", "tf must be one of 5m, 15m, 1h, 4h");

    const provider = getProvider();
    if (!symbol || !(await isKnownSymbol(provider, symbol))) {
      return json({ error: "unknown_symbol", message: `Unknown symbol: ${symbol}` }, 404);
    }

    const fromParam = parseIntParam(params.get("from"));
    const toParam = parseIntParam(params.get("to"));
    if (fromParam === null || toParam === null) return badRequest("bad_range", "from and to must be unix seconds");

    const cfg = TF_CONFIG[tf];
    const nowSec = Math.floor(Date.now() / 1000);
    const to = Math.min(toParam ?? nowSec, nowSec);
    const from = fromParam ?? to - cfg.initialLoad;
    if (from > to) return badRequest("bad_range", "from must be <= to");
    if (to - from > MAX_SPAN_WINDOWS * cfg.maxWindow) {
      return badRequest("range_too_large", `Range may span at most ${MAX_SPAN_WINDOWS * cfg.maxWindow}s for ${tf}`);
    }

    const getCandles = getCandlesService(provider);
    const result = await getCandles({ symbol, tf, from, to, isDefaultRange: fromParam === undefined && toParam === undefined });
    return json({ symbol, tf, ...result });
  } catch (err) {
    return errorResponse(err);
  }
}
