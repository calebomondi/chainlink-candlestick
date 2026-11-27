import { isTimeframe, type Timeframe } from "@/lib/timeframes";
import { DEFAULT_TWAP_MODE, parseTwapMode, serializeTwapMode, type TwapMode } from "@/lib/twap";

/** Cookie that remembers the last symbol/timeframe/TWAP mode, so a bare `/` reopens it (PLAN.md §5.5). */
export const LAST_VIEW_COOKIE = "lastView";

export function serializeLastView(symbol: string, tf: Timeframe, twap: TwapMode = DEFAULT_TWAP_MODE): string {
  return `${encodeURIComponent(symbol)}|${tf}|${serializeTwapMode(twap)}`;
}

/** Accepts the older `symbol|tf` form too; a missing or invalid mode becomes the default. */
export function parseLastView(value: string | undefined): { symbol: string; tf: Timeframe; twap: TwapMode } | null {
  if (!value) return null;
  const [rawSymbol, tf, twap] = value.split("|");
  if (!rawSymbol || !isTimeframe(tf)) return null;
  try {
    return { symbol: decodeURIComponent(rawSymbol), tf, twap: parseTwapMode(twap) ?? DEFAULT_TWAP_MODE };
  } catch {
    return null;
  }
}
