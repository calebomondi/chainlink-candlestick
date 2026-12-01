"use client";

import { useMemo } from "react";
import type { Candle } from "@/lib/providers/types";
import { computeTwap, TwapTracker, type TwapConfig, type TwapCandle } from "@/lib/twap";

const NO_CANDLES: TwapCandle[] = [];

/**
 * TWAP candles for the chart (TWAP_PLAN.md §3.2, TWAP_CANDLES_PLAN.md §3.2).
 *
 * - `candles` come from history and are recomputed when the price candles change
 *   (initial load, older pages, reconciliation refetches) or the config does.
 * - `live` is the forming bar's TWAP candle, from a tracker seeded with the same
 *   history, so it continues the series exactly.
 */
export function useTwap(
  candles: Candle[],
  currentBar: Candle | null,
  cfg: TwapConfig | null,
): { candles: TwapCandle[]; live: TwapCandle | null } {
  const twapCandles = useMemo(() => (cfg ? computeTwap(candles, cfg) : NO_CANDLES), [candles, cfg]);
  const tracker = useMemo(() => (cfg ? new TwapTracker(cfg, candles) : null), [candles, cfg]);
  // `update` mutates the tracker, but it's idempotent for a given bar: the same bar
  // again just recomputes the same forming point, and older bars are ignored. So a
  // repeated call (e.g. Strict Mode double rendering) gives the same result.
  const live = useMemo(() => (tracker && currentBar ? tracker.update(currentBar) : null), [tracker, currentBar]);
  return { candles: twapCandles, live };
}
