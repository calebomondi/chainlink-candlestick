"use client";

import { useMemo } from "react";
import type { Candle } from "@/lib/providers/types";
import { computeTwap, TwapTracker, type TwapConfig, type TwapCandle } from "@/lib/twap";

const NO_POINTS: TwapCandle[] = [];

/**
 * TWAP line for the chart (TWAP_PLAN.md §3.2).
 *
 * - `points` come from history and are recomputed when the candles change (initial
 *   load, older pages, reconciliation refetches) or the config does.
 * - `live` is the forming bar's point, from a tracker seeded with the same history,
 *   so it continues the line exactly.
 */
export function useTwap(
  candles: Candle[],
  currentBar: Candle | null,
  cfg: TwapConfig | null,
): { points: TwapCandle[]; live: TwapCandle | null } {
  const points = useMemo(() => (cfg ? computeTwap(candles, cfg) : NO_POINTS), [candles, cfg]);
  const tracker = useMemo(() => (cfg ? new TwapTracker(cfg, candles) : null), [candles, cfg]);
  // `update` mutates the tracker, but it's idempotent for a given bar: the same bar
  // again just recomputes the same forming point, and older bars are ignored. So a
  // repeated call (e.g. Strict Mode double rendering) gives the same result.
  const live = useMemo(() => (tracker && currentBar ? tracker.update(currentBar) : null), [tracker, currentBar]);
  return { points, live };
}
