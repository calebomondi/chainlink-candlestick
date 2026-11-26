"use client";

import { useCallback, useRef, useState } from "react";
import { useCandles } from "@/hooks/useCandles";
import { useLiveBar, type LiveChartApi } from "@/hooks/useLiveBar";
import { formatChange, formatPrice } from "@/lib/format";
import type { Candle, SymbolInfo } from "@/lib/providers/types";
import type { Timeframe } from "@/lib/timeframes";
import { CandleChart } from "./CandleChart";
import { StatusDot } from "./StatusDot";
import { SymbolPicker } from "./SymbolPicker";
import { TimeframeToggle } from "./TimeframeToggle";

interface Props {
  initialSymbol: string;
  initialTf: Timeframe;
  symbols: SymbolInfo[];
  groups: string[];
  providerName: "mock" | "chainlink";
}

/** Stable empty series, so re-renders while loading don't look like new data to the chart. */
const NO_CANDLES: Candle[] = [];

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
  const chartRef = useRef<LiveChartApi>(null);
  const shownCandles = key === `${symbol}|${tf}` ? candles : NO_CANDLES;
  const live = useLiveBar(symbol, tf, shownCandles, key, chartRef);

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

  const first = shownCandles[0];
  const lastPrice = live.livePrice?.price ?? shownCandles.at(-1)?.close;
  const change = first && lastPrice !== undefined ? formatChange(first.open, lastPrice) : null;
  const up = first && lastPrice !== undefined ? lastPrice >= first.open : true;

  return (
    <div className="shell">
      <header className="toolbar">
        <SymbolPicker symbols={symbols} groups={groups} value={symbol} onChange={changeSymbol} />
        <TimeframeToggle value={tf} onChange={changeTf} />
        {lastPrice !== undefined && (
          <div className="last-price" data-testid="last-price">
            <span className="price">{formatPrice(lastPrice)}</span>
            {change && <span className={up ? "change up" : "change down"}>{change}</span>}
          </div>
        )}
        <div className="spacer" />
        <StatusDot status={live.status} />
        {providerName === "mock" && (
          <span className="badge mock" title="PRICE_PROVIDER=mock: prices are simulated">
            MOCK DATA
          </span>
        )}
      </header>

      <main className="chart-area">
        <CandleChart ref={chartRef} candles={shownCandles} seriesKey={key} />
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
