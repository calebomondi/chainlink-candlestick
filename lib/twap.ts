import type { Candle } from "@/lib/providers/types";
import type { Timeframe } from "@/lib/timeframes";

// Time-weighted average price overlay (TWAP_PLAN.md). Every bar on a timeframe spans
// the same time, so TWAP over bars is the plain mean of one price per bar.

const DAY = 86_400;
const WEEK = 7 * DAY;
/** 1 Jan 1970 was a Thursday; the first Monday 00:00 UTC is 4 days later. */
const MONDAY_OFFSET = 4 * DAY;

export type TwapMode = "off" | "session" | 20 | 50;
export const TWAP_MODES: readonly TwapMode[] = ["off", "session", 20, 50];
export const DEFAULT_TWAP_MODE: TwapMode = "session";

export function serializeTwapMode(mode: TwapMode): string {
  return String(mode);
}

export function parseTwapMode(value: unknown): TwapMode | null {
  if (typeof value !== "string") return null;
  return TWAP_MODES.find((m) => String(m) === value) ?? null;
}

/** Axis/legend label for a mode, e.g. "TWAP" or "TWAP 20". */
export function twapTitle(mode: Exclude<TwapMode, "off">): string {
  return mode === "session" ? "TWAP" : `TWAP ${mode}`;
}

export interface TwapConfig {
  mode: Exclude<TwapMode, "off">;
  tf: Timeframe;
  /** Skip closed-market bars (o=h=l=c). True for forex and equities, false for crypto. */
  skipClosedBars: boolean;
}

/**
 * How the TWAP moved during one bar (TWAP_CANDLES_PLAN.md §1). With f(x) = the TWAP
 * if this bar's price were x: close = f(typical price) (the TWAP after the bar), open =
 * the previous candle's close (or f(bar.open) at a session start / rolling warm-up),
 * high/low = f(bar.high)/f(bar.low) widened to contain open and close.
 */
export interface TwapCandle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

export function typicalPrice(c: Candle): number {
  return (c.high + c.low + c.close) / 3;
}

/** The API returns closed market hours as flat bars (PLAN.md §9.8). */
export function isClosedBar(c: Candle): boolean {
  return c.open === c.high && c.high === c.low && c.low === c.close;
}

/** Session start for `time`: 00:00 UTC, or Monday 00:00 UTC for 4H (TWAP_PLAN.md §1.1). */
export function sessionAnchor(time: number, tf: Timeframe): number {
  if (tf === "4h") return Math.floor((time - MONDAY_OFFSET) / WEEK) * WEEK + MONDAY_OFFSET;
  return Math.floor(time / DAY) * DAY;
}

/**
 * Incremental TWAP. Feed bars in time order with `update`; the newest bar is the
 * "forming" bar and may be updated again with the same time (live ticks). A bar
 * with a newer time commits the previous one. Older times are ignored.
 *
 * `computeTwap` runs history through this same class, so the history line and the
 * live point can't disagree.
 */
export class TwapTracker {
  private forming: Candle | null = null;
  // Session state for committed bars.
  private anchor: number | null = null;
  private sum = 0;
  private count = 0;
  /** True while still inside the first session, whose start wasn't loaded. */
  private incomplete = false;
  // Rolling state: prices of the last N-1 committed counted bars.
  private window: number[] = [];
  /** Close of the last committed candle; the next candle opens here. Cleared at a session reset (Session mode). */
  private prevClose: number | null = null;

  constructor(
    private readonly cfg: TwapConfig,
    history: readonly Candle[] = [],
  ) {
    for (const c of history) this.update(c);
  }

  /** Apply the forming bar. Returns its TWAP candle, or null if it has none (or is older than the forming bar). */
  update(bar: Candle): TwapCandle | null {
    if (this.forming && bar.time < this.forming.time) return null;
    if (this.anchor === null) {
      this.anchor = sessionAnchor(bar.time, this.cfg.tf);
      this.incomplete = bar.time > this.anchor;
    }
    if (this.forming && bar.time > this.forming.time) this.commit(this.forming);
    this.forming = { ...bar };
    return this.pointFor(this.forming);
  }

  private counted(bar: Candle): boolean {
    return !(this.cfg.skipClosedBars && isClosedBar(bar));
  }

  private commit(bar: Candle): void {
    const a = sessionAnchor(bar.time, this.cfg.tf);
    if (a !== this.anchor) {
      this.anchor = a;
      this.sum = 0;
      this.count = 0;
      this.incomplete = false;
      if (this.cfg.mode === "session") this.prevClose = null;
    }
    if (!this.counted(bar)) return;
    // The bar's final candle, from the state before it's added.
    const candle = this.pointFor(bar);
    if (candle) this.prevClose = candle.close;
    const p = typicalPrice(bar);
    this.sum += p;
    this.count++;
    if (this.cfg.mode !== "session") {
      this.window.push(p);
      if (this.window.length > this.cfg.mode - 1) this.window.shift();
    }
  }

  private pointFor(bar: Candle): TwapCandle | null {
    if (!this.counted(bar)) return null;
    let f: (x: number) => number;
    let prev: number | null;
    if (this.cfg.mode === "session") {
      const sameSession = sessionAnchor(bar.time, this.cfg.tf) === this.anchor;
      if (sameSession && this.incomplete) return null;
      const sum = sameSession ? this.sum : 0;
      const count = sameSession ? this.count : 0;
      f = (x) => (sum + x) / (count + 1);
      prev = sameSession ? this.prevClose : null;
    } else {
      const n = this.cfg.mode;
      if (this.window.length < n - 1) return null;
      // Re-summing ≤ 49 values keeps the result exact (no running-sum drift).
      const sum = this.window.reduce((s, v) => s + v, 0);
      f = (x) => (sum + x) / n;
      prev = this.prevClose;
    }
    const close = f(typicalPrice(bar));
    const open = prev ?? f(bar.open);
    // Widen to contain open and close: a gap can put open outside [f(low), f(high)].
    return {
      time: bar.time,
      open,
      high: Math.max(open, close, f(bar.high)),
      low: Math.min(open, close, f(bar.low)),
      close,
    };
  }
}

/** TWAP candles for ascending, deduped price candles (TWAP_PLAN.md §1.2, TWAP_CANDLES_PLAN.md §1). */
export function computeTwap(candles: readonly Candle[], cfg: TwapConfig): TwapCandle[] {
  const tracker = new TwapTracker(cfg);
  const points: TwapCandle[] = [];
  for (const c of candles) {
    const p = tracker.update(c);
    if (p) points.push(p);
  }
  return points;
}
