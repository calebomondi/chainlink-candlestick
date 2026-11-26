import type { Candle } from "@/lib/providers/types";
import { bucketStart } from "@/lib/timeframes";

/**
 * Builds the live bar for one symbol and timeframe from price ticks (PLAN.md §5.3).
 *
 * Buckets are `anchor + k * seconds`. The anchor defaults to 0 (epoch-aligned).
 * Seeding with the last historical bar anchors buckets to that bar's time, which
 * keeps live bars aligned with upstream even if upstream isn't epoch-aligned.
 */
export class LiveBarAggregator {
  private current: Candle | null = null;
  private anchor: number;

  constructor(
    readonly seconds: number,
    anchor = 0,
  ) {
    if (!(seconds > 0)) throw new RangeError("seconds must be positive");
    this.anchor = anchor;
  }

  /** Start from a known bar (normally the newest historical bar). */
  seed(bar: Candle | null | undefined): void {
    this.current = bar ? { ...bar } : null;
    if (bar) this.anchor = bar.time;
  }

  /** The bar currently being built, if any. */
  bar(): Candle | null {
    return this.current ? { ...this.current } : null;
  }

  /**
   * Apply a tick. Returns the bar to pass to `series.update()`, or null if the
   * tick is older than the current bar and was ignored.
   */
  push(price: number, time: number): Candle | null {
    if (!Number.isFinite(price) || !Number.isFinite(time)) return null;
    const bucket = bucketStart(time, this.seconds, this.anchor);
    const cur = this.current;

    if (cur && bucket < cur.time) return null;

    if (cur && bucket === cur.time) {
      cur.high = Math.max(cur.high, price);
      cur.low = Math.min(cur.low, price);
      cur.close = price;
      return { ...cur };
    }

    // New bar. Skipped buckets stay empty (no invented bars, e.g. market closed).
    this.current = { time: bucket, open: price, high: price, low: price, close: price };
    return { ...this.current };
  }

  /**
   * Replace a bar with authoritative values (reconciliation, PLAN.md §5.3).
   * Only affects the current bar; returns true if it was updated.
   */
  reconcile(bar: Candle): boolean {
    if (!this.current || bar.time !== this.current.time) return false;
    this.current = { ...bar };
    return true;
  }
}
