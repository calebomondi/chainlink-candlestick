"use client";

import { TF_CONFIG, TIMEFRAMES, type Timeframe } from "@/lib/timeframes";

interface Props {
  value: Timeframe;
  onChange: (tf: Timeframe) => void;
}

export function TimeframeToggle({ value, onChange }: Props) {
  return (
    <div className="tf-toggle" role="radiogroup" aria-label="Timeframe">
      {TIMEFRAMES.map((tf) => (
        <button
          key={tf}
          type="button"
          role="radio"
          aria-checked={tf === value}
          className={tf === value ? "active" : undefined}
          onClick={() => onChange(tf)}
        >
          {TF_CONFIG[tf].label}
        </button>
      ))}
    </div>
  );
}
