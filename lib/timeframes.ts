// Timeframe table from PLAN.md §1.

export const TIMEFRAMES = ["5m", "15m", "1h", "4h"] as const;
export type Timeframe = (typeof TIMEFRAMES)[number];

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * Fraction of the documented per-request window we actually use.
 * Bounds are documented as inclusive bar times, but we keep a margin in case
 * the server-side check differs (PLAN.md §9.5).
 */
export const WINDOW_SAFETY = 0.98;

export interface TimeframeConfig {
  /** Label shown in the toggle. */
  label: string;
  /** Value sent as `resolution` to the upstream API. */
  resolution: string;
  /** Bar length in seconds. */
  seconds: number;
  /** Documented maximum `to - from` per upstream request, in seconds. */
  maxWindow: number;
  /** Window we request per chunk (maxWindow with the safety margin applied). */
  chunkWindow: number;
  /** How far back the first load reaches, in seconds. */
  initialLoad: number;
}

function tf(label: string, resolution: string, seconds: number, maxWindow: number, initialLoad: number): TimeframeConfig {
  return {
    label,
    resolution,
    seconds,
    maxWindow,
    chunkWindow: Math.floor(maxWindow * WINDOW_SAFETY),
    initialLoad,
  };
}

export const TF_CONFIG: Record<Timeframe, TimeframeConfig> = {
  "5m": tf("5m", "5m", 5 * MINUTE, 5 * DAY, 2 * DAY),
  "15m": tf("15m", "15m", 15 * MINUTE, 5 * DAY, 5 * DAY),
  "1h": tf("1H", "1h", HOUR, 90 * DAY, 30 * DAY),
  "4h": tf("4H", "4h", 4 * HOUR, 180 * DAY, 90 * DAY),
};

export const DEFAULT_TIMEFRAME: Timeframe = "15m";

export function isTimeframe(value: unknown): value is Timeframe {
  return typeof value === "string" && (TIMEFRAMES as readonly string[]).includes(value);
}

/**
 * Start time (unix seconds) of the bar containing `time`.
 * `anchor` is any known bar start; buckets are `anchor + k * seconds`.
 * The default anchor of 0 gives epoch-aligned buckets (00:00, 04:00, … UTC for 4H).
 */
export function bucketStart(time: number, seconds: number, anchor = 0): number {
  return anchor + Math.floor((time - anchor) / seconds) * seconds;
}
