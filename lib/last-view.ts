import { isTimeframe, type Timeframe } from "@/lib/timeframes";

/** Cookie that remembers the last symbol/timeframe, so a bare `/` reopens it (PLAN.md §5.5). */
export const LAST_VIEW_COOKIE = "lastView";

export function serializeLastView(symbol: string, tf: Timeframe): string {
  return `${encodeURIComponent(symbol)}|${tf}`;
}

export function parseLastView(value: string | undefined): { symbol: string; tf: Timeframe } | null {
  if (!value) return null;
  const [rawSymbol, tf] = value.split("|");
  if (!rawSymbol || !isTimeframe(tf)) return null;
  try {
    return { symbol: decodeURIComponent(rawSymbol), tf };
  } catch {
    return null;
  }
}
