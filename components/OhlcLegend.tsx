import { formatChange, formatPrice, priceFormatFor } from "@/lib/format";
import type { Candle } from "@/lib/providers/types";

interface Props {
  bar: Candle | null;
  /** Precision reference, so every value lines up (e.g. the last close). */
  reference: number | undefined;
  hovering: boolean;
  /** TWAP at this bar, if the overlay is on and the bar has a point. */
  twap?: number | null;
  /** Label for the TWAP value, e.g. "TWAP 20". */
  twapLabel?: string;
}

/** O/H/L/C and change for the bar under the crosshair, or the live bar (PLAN.md §5.5). */
export function OhlcLegend({ bar, reference, hovering, twap, twapLabel = "TWAP" }: Props) {
  if (!bar) return null;
  const { precision } = priceFormatFor(reference ?? bar.close);
  const up = bar.close >= bar.open;
  const fmt = (v: number) => formatPrice(v, precision);
  return (
    <div className="ohlc" data-testid="ohlc" data-hovering={hovering}>
      <span>
        O <b>{fmt(bar.open)}</b>
      </span>
      <span>
        H <b>{fmt(bar.high)}</b>
      </span>
      <span>
        L <b>{fmt(bar.low)}</b>
      </span>
      <span>
        C <b>{fmt(bar.close)}</b>
      </span>
      <span className={up ? "up" : "down"}>{formatChange(bar.open, bar.close)}</span>
      {twap != null && (
        <span className="twap" data-testid="ohlc-twap" title={`Close vs ${twapLabel}`}>
          {twapLabel} <b>{fmt(twap)}</b> <span className={bar.close >= twap ? "up" : "down"}>{formatChange(twap, bar.close)}</span>
        </span>
      )}
    </div>
  );
}
