import { formatChange, formatPrice, priceFormatFor } from "@/lib/format";
import type { Candle } from "@/lib/providers/types";
import type { TwapCandle } from "@/lib/twap";

interface Props {
  bar: Candle | null;
  /** Precision reference, so every value lines up (e.g. the last close). */
  reference: number | undefined;
  hovering: boolean;
  /** TWAP candle at this bar, if TWAP is on and the bar has one. */
  twap?: TwapCandle | null;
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
      {twap && (
        <span className="twap" data-testid="ohlc-twap">
          {twapLabel} O <b>{fmt(twap.open)}</b> H <b>{fmt(twap.high)}</b> L <b>{fmt(twap.low)}</b> C <b>{fmt(twap.close)}</b>{" "}
          <span className={bar.close >= twap.close ? "up" : "down"} title={`Price close vs ${twapLabel} close`}>
            {formatChange(twap.close, bar.close)} vs {twapLabel}
          </span>
        </span>
      )}
    </div>
  );
}
