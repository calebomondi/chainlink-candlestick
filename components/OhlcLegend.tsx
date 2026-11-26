import { formatChange, formatPrice, priceFormatFor } from "@/lib/format";
import type { Candle } from "@/lib/providers/types";

interface Props {
  bar: Candle | null;
  /** Precision reference, so every value lines up (e.g. the last close). */
  reference: number | undefined;
  hovering: boolean;
}

/** O/H/L/C and change for the bar under the crosshair, or the live bar (PLAN.md §5.5). */
export function OhlcLegend({ bar, reference, hovering }: Props) {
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
    </div>
  );
}
