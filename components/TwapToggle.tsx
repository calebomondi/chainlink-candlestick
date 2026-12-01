"use client";

import { TWAP_MODES, type TwapMode } from "@/lib/twap";

interface Props {
  value: TwapMode;
  onChange: (mode: TwapMode) => void;
}

/** How to read the TWAP pane (TWAP_CANDLES_PLAN.md §1). */
const CANDLES =
  " Shown as candles below the chart: the body is how the TWAP moved during the bar; the wicks are how far it would move if the bar traded at its high or low.";

const LABELS: Record<string, { label: string; title: string }> = {
  off: { label: "Off", title: "Hide the TWAP pane" },
  session: {
    label: "Session",
    title: "Session TWAP: average typical price (H+L+C)/3 since 00:00 UTC (since Monday 00:00 UTC on 4H). Computed from the chart's candles." + CANDLES,
  },
  "20": { label: "20", title: "Rolling TWAP: average typical price of the last 20 bars. Computed from the chart's candles." + CANDLES },
  "50": { label: "50", title: "Rolling TWAP: average typical price of the last 50 bars. Computed from the chart's candles." + CANDLES },
};

/** TWAP overlay mode (TWAP_PLAN.md §3.4). Same segmented style as the timeframe toggle. */
export function TwapToggle({ value, onChange }: Props) {
  return (
    <div className="twap-control">
      <span className="twap-label" aria-hidden>
        TWAP
      </span>
      <div className="tf-toggle twap-toggle" role="radiogroup" aria-label="TWAP">
        {TWAP_MODES.map((mode) => {
          const { label, title } = LABELS[String(mode)];
          return (
            <button
              key={String(mode)}
              type="button"
              role="radio"
              aria-checked={mode === value}
              className={mode === value ? "active" : undefined}
              title={title}
              onClick={() => onChange(mode)}
            >
              {label}
            </button>
          );
        })}
      </div>
    </div>
  );
}
