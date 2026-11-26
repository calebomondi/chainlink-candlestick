export interface PriceFormat {
  precision: number;
  minMove: number;
}

/** Decimal places by price magnitude (PLAN.md §5.1, plus a 3-decimal tier for 10–1000, e.g. stocks and USDJPY). */
export function priceFormatFor(price: number): PriceFormat {
  const p = Math.abs(price);
  let precision: number;
  if (!Number.isFinite(p) || p >= 1000) precision = 2;
  else if (p >= 10) precision = 3;
  else if (p >= 1) precision = 4;
  else if (p >= 0.01) precision = 6;
  else precision = 8;
  return { precision, minMove: Number((10 ** -precision).toFixed(precision)) };
}

export function formatPrice(price: number, precision = priceFormatFor(price).precision): string {
  if (!Number.isFinite(price)) return "—";
  return price.toLocaleString("en-US", {
    minimumFractionDigits: precision,
    maximumFractionDigits: precision,
  });
}

/** Percent change from `from` to `to`, e.g. "+1.23%". */
export function formatChange(from: number, to: number): string {
  if (!Number.isFinite(from) || !Number.isFinite(to) || from === 0) return "—";
  const pct = ((to - from) / from) * 100;
  const sign = pct > 0 ? "+" : pct < 0 ? "−" : "";
  return `${sign}${Math.abs(pct).toFixed(2)}%`;
}
