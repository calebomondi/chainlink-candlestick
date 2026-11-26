import type { Candle } from "@/lib/providers/types";

const DAY = 86_400;

/**
 * The open of the current session: the first loaded bar on the same UTC day as
 * `time` (PLAN.md §5.5). For 24/7 markets that's 00:00 UTC; for equities and
 * forex it's that day's first traded bar. Returns null if no such bar is loaded.
 */
export function sessionOpen(candles: Candle[], time: number): Candle | null {
  const dayStart = Math.floor(time / DAY) * DAY;
  // Bars are ascending; walk back from the end to the first bar of the day.
  let found: Candle | null = null;
  for (let i = candles.length - 1; i >= 0 && candles[i].time >= dayStart; i--) found = candles[i];
  return found;
}
