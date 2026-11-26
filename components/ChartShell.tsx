"use client";

import { useCallback, useState } from "react";
import { useCandles } from "@/hooks/useCandles";
import { formatChange, formatPrice } from "@/lib/format";
import type { SymbolInfo } from "@/lib/providers/types";
import type { Timeframe } from "@/lib/timeframes";
import { CandleChart } from "./CandleChart";
import { SymbolPicker } from "./SymbolPicker";
import { TimeframeToggle } from "./TimeframeToggle";

interface Props {
  initialSymbol: string;
  initialTf: Timeframe;
  symbols: SymbolInfo[];
  groups: string[];
  providerName: "mock" | "chainlink";
}

/** Keeps `?symbol=&tf=` in the URL without a server round trip (PLAN.md §5.5). */
function syncUrl(symbol: string, tf: Timeframe) {
  const url = new URL(window.location.href);
  url.searchParams.set("symbol", symbol);
  url.searchParams.set("tf", tf);
  window.history.replaceState(null, "", url);
}

export function ChartShell({ initialSymbol, initialTf, symbols, groups, providerName }: Props) {
  const [symbol, setSymbol] = useState(initialSymbol);
  const [tf, setTf] = useState<Timeframe>(initialTf);
  const { status, candles, error, key, reload } = useCandles(symbol, tf);

  const changeSymbol = useCallback(
    (s: string) => {
      setSymbol(s);
      syncUrl(s, tf);
    },
    [tf],
  );
  const changeTf = useCallback(
    (t: Timeframe) => {
      setTf(t);
      syncUrl(symbol, t);
    },
    [symbol],
  );

  const last = candles.at(-1);
  const first = candles[0];
  const change = first && last ? formatChange(first.open, last.close) : null;
  const up = first && last ? last.close >= first.open : true;

  return (
    <div className="shell">
      <header className="toolbar">
        <SymbolPicker symbols={symbols} groups={groups} value={symbol} onChange={changeSymbol} />
        <TimeframeToggle value={tf} onChange={changeTf} />
        {last && (
          <div className="last-price" data-testid="last-price">
            <span className="price">{formatPrice(last.close)}</span>
            {change && <span className={up ? "change up" : "change down"}>{change}</span>}
          </div>
        )}
        <div className="spacer" />
        {providerName === "mock" && (
          <span className="badge mock" title="PRICE_PROVIDER=mock: prices are simulated">
            MOCK DATA
          </span>
        )}
      </header>

      <main className="chart-area">
        <CandleChart candles={key === `${symbol}|${tf}` ? candles : []} seriesKey={key} />
        {status === "loading" && (
          <div className="overlay" role="status">
            <div className="spinner" aria-hidden />
            Loading {symbol} {tf}…
          </div>
        )}
        {status === "ready" && candles.length === 0 && (
          <div className="overlay" role="status">
            No data for {symbol} on {tf}.
          </div>
        )}
        {status === "error" && (
          <div className="overlay error" role="alert">
            <p>Couldn&apos;t load {symbol}: {error}</p>
            <button type="button" onClick={reload}>
              Retry
            </button>
          </div>
        )}
      </main>
    </div>
  );
}
