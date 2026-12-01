"use client";

import { useCallback, useMemo, useRef, useState } from "react";
import { useCandles } from "@/hooks/useCandles";
import { useLiveBar, type LiveChartApi } from "@/hooks/useLiveBar";
import { useTwap } from "@/hooks/useTwap";
import { formatChange, formatPrice } from "@/lib/format";
import { LAST_VIEW_COOKIE, serializeLastView } from "@/lib/last-view";
import type { Candle, SymbolInfo } from "@/lib/providers/types";
import { sessionOpen } from "@/lib/session";
import type { Timeframe } from "@/lib/timeframes";
import { serializeTwapMode, twapTitle, type TwapCandle, type TwapConfig, type TwapMode } from "@/lib/twap";
import { CandleChart } from "./CandleChart";
import { OhlcLegend } from "./OhlcLegend";
import { StatusDot } from "./StatusDot";
import { SymbolPicker } from "./SymbolPicker";
import { TimeframeToggle } from "./TimeframeToggle";
import { TwapToggle } from "./TwapToggle";

interface Props {
  initialSymbol: string;
  initialTf: Timeframe;
  initialTwap: TwapMode;
  symbols: SymbolInfo[];
  groups: string[];
  providerName: "mock" | "chainlink";
}

/** Stable empty series, so re-renders while loading don't look like new data to the chart. */
const NO_CANDLES: Candle[] = [];

/**
 * Keep `?symbol=&tf=&twap=` in the URL without a server round trip, and remember the
 * view in a cookie so a bare `/` reopens it, server-rendered without a flash (PLAN.md §5.5).
 */
function persistView(symbol: string, tf: Timeframe, twap: TwapMode) {
  const url = new URL(window.location.href);
  url.searchParams.set("symbol", symbol);
  url.searchParams.set("tf", tf);
  url.searchParams.set("twap", serializeTwapMode(twap));
  window.history.replaceState(null, "", url);
  document.cookie = `${LAST_VIEW_COOKIE}=${serializeLastView(symbol, tf, twap)}; path=/; max-age=${60 * 60 * 24 * 365}; samesite=lax`;
}

export function ChartShell({ initialSymbol, initialTf, initialTwap, symbols, groups, providerName }: Props) {
  const [symbol, setSymbol] = useState(initialSymbol);
  const [tf, setTf] = useState<Timeframe>(initialTf);
  const { status, candles, error, key, reload, loadOlder, loadingOlder } = useCandles(symbol, tf);
  const chartRef = useRef<LiveChartApi>(null);
  const shownCandles = key === `${symbol}|${tf}` ? candles : NO_CANDLES;
  const live = useLiveBar(symbol, tf, shownCandles, key, chartRef);
  const [hovered, setHovered] = useState<{ bar: Candle; twap: TwapCandle | null } | null>(null);
  const onHover = useCallback((bar: Candle | null, twap: TwapCandle | null) => setHovered(bar ? { bar, twap } : null), []);
  const [twapMode, setTwapMode] = useState<TwapMode>(initialTwap);

  const changeSymbol = useCallback(
    (s: string) => {
      setSymbol(s);
      setHovered(null);
      persistView(s, tf, twapMode);
    },
    [tf, twapMode],
  );
  const changeTf = useCallback(
    (t: Timeframe) => {
      setTf(t);
      setHovered(null);
      persistView(symbol, t, twapMode);
    },
    [symbol, twapMode],
  );
  const changeTwap = useCallback(
    (m: TwapMode) => {
      setTwapMode(m);
      persistView(symbol, tf, m);
    },
    [symbol, tf],
  );

  const lastCandle = shownCandles.at(-1);
  const lastPrice = live.livePrice?.price ?? lastCandle?.close;
  const open = lastCandle ? sessionOpen(shownCandles, live.livePrice?.time ?? lastCandle.time) : null;
  const change = open && lastPrice !== undefined ? formatChange(open.open, lastPrice) : null;
  const up = open && lastPrice !== undefined ? lastPrice >= open.open : true;
  // Live bar if it's at least as new as the history; otherwise the last historical bar.
  const currentBar = live.liveBar && (!lastCandle || live.liveBar.time >= lastCandle.time) ? live.liveBar : (lastCandle ?? null);

  // Closed-market flat bars only skew the average for markets that close (TWAP_PLAN.md §1.2).
  const group = symbols.find((s) => s.symbol === symbol)?.group;
  const twapCfg = useMemo<TwapConfig | null>(
    () => (twapMode === "off" ? null : { mode: twapMode, tf, skipClosedBars: group !== "crypto" }),
    [twapMode, tf, group],
  );
  const twap = useTwap(shownCandles, currentBar, twapCfg);
  const twapSeries = twapCfg ? { ...twap, title: twapTitle(twapCfg.mode) } : null;
  // Not hovering: the forming bar's TWAP, if it has one, so the legend matches the live bar.
  const currentTwap = twapSeries && currentBar && twap.live?.time === currentBar.time ? twap.live : null;

  return (
    <div className="shell">
      <header className="toolbar">
        <SymbolPicker symbols={symbols} groups={groups} value={symbol} onChange={changeSymbol} />
        <TimeframeToggle value={tf} onChange={changeTf} />
        <TwapToggle value={twapMode} onChange={changeTwap} />
        {lastPrice !== undefined && (
          <div className="last-price" data-testid="last-price">
            <span className="price">{formatPrice(lastPrice)}</span>
            {change && (
              <span className={up ? "change up" : "change down"} title="Change since the session open (first bar of the UTC day)">
                {change} <span className="change-label">today</span>
              </span>
            )}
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
        <CandleChart ref={chartRef} candles={shownCandles} seriesKey={key} onReachStart={loadOlder} onHover={onHover} twap={twapSeries} />
        <OhlcLegend
          bar={hovered?.bar ?? currentBar}
          reference={lastPrice}
          hovering={hovered !== null}
          twap={(hovered ? hovered.twap : currentTwap)?.close ?? null}
          twapLabel={twapSeries?.title}
        />
        {loadingOlder && (
          <div className="older-loading" role="status">
            <div className="spinner small" aria-hidden />
            Loading older bars…
          </div>
        )}
        {status === "loading" && (
          <div className="overlay" role="status">
            <div className="spinner" aria-hidden />
            Loading {symbol} {tf}…
          </div>
        )}
        {status === "ready" && shownCandles.length === 0 && (
          <div className="overlay" role="status">
            No data for {symbol} on {tf}.
          </div>
        )}
        {status === "error" && (
          <div className="overlay error" role="alert">
            <p>
              Couldn&apos;t load {symbol}: {error}
            </p>
            <button type="button" onClick={reload}>
              Retry
            </button>
          </div>
        )}
      </main>
    </div>
  );
}
