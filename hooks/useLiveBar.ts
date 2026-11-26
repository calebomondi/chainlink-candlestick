"use client";

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { LiveBarAggregator } from "@/lib/aggregator";
import type { Candle, Tick } from "@/lib/providers/types";
import { TF_CONFIG, type Timeframe } from "@/lib/timeframes";
import { useLiveTicks, type LiveStatus } from "./useLiveTicks";

export interface LiveChartApi {
  /** Apply a live bar (`series.update`). Ignored if the chart has no data or the bar is older than its last bar. */
  update(bar: Candle): void;
}

/** Ticks kept for replay onto freshly loaded history (~15 minutes at 1 tick/s). */
const BUFFER_LIMIT = 900;

export interface LivePrice {
  symbol: string;
  price: number;
  time: number;
}

interface LiveState extends LivePrice {
  key: string;
  /** The live bar for `key` after this tick, if the aggregator is running. */
  bar: Candle | null;
}

/**
 * Wires live ticks into the chart (PLAN.md §5.3):
 * - the stream is opened before history arrives, and ticks are buffered;
 * - when history for (symbol, tf) arrives, its last bar seeds the aggregator and
 *   buffered ticks from that bar onwards are replayed;
 * - after that, each tick updates the live bar through `chart.update()`.
 */
export function useLiveBar(
  symbol: string,
  tf: Timeframe,
  candles: Candle[],
  candlesKey: string,
  chart: RefObject<LiveChartApi | null>,
): { status: LiveStatus; livePrice: LivePrice | null; liveBar: Candle | null } {
  const key = `${symbol}|${tf}`;
  const buffer = useRef<{ symbol: string; ticks: Tick[] }>({ symbol, ticks: [] });
  const agg = useRef<{ key: string; agg: LiveBarAggregator } | null>(null);
  const [live, setLive] = useState<LiveState | null>(null);

  const onTick = useCallback(
    (tick: Tick) => {
      if (buffer.current.symbol !== tick.symbol) buffer.current = { symbol: tick.symbol, ticks: [] };
      const ticks = buffer.current.ticks;
      ticks.push(tick);
      if (ticks.length > BUFFER_LIMIT) ticks.splice(0, ticks.length - BUFFER_LIMIT);

      const a = agg.current;
      let bar: Candle | null = null;
      if (a && a.key === key) {
        bar = a.agg.push(tick.price, tick.time);
        if (bar) chart.current?.update(bar);
      }
      setLive({ key, symbol: tick.symbol, price: tick.price, time: tick.time, bar: bar ?? a?.agg.bar() ?? null });
    },
    [key, chart],
  );

  const status = useLiveTicks(symbol, onTick);

  // (Re)seed whenever history for the current series is (re)loaded. This runs after
  // the chart's own effect has called setData, so the replayed bar lands on top.
  useEffect(() => {
    if (candlesKey !== key) {
      agg.current = null;
      return;
    }
    const a = new LiveBarAggregator(TF_CONFIG[tf].seconds);
    const last = candles.at(-1);
    a.seed(last);
    agg.current = { key, agg: a };

    const ticks = buffer.current.symbol === symbol ? buffer.current.ticks : [];
    // Replay; when the replay crosses into a new bar, flush the finished one first.
    let bar: Candle | null = null;
    for (const t of ticks) {
      if (last && t.time < last.time) continue;
      const next = a.push(t.price, t.time);
      if (!next) continue;
      if (bar && next.time !== bar.time) chart.current?.update(bar);
      bar = next;
    }
    if (bar) chart.current?.update(bar);
  }, [candles, candlesKey, key, symbol, tf, chart]);

  return {
    status,
    livePrice: live?.symbol === symbol ? live : null,
    liveBar: live?.key === key ? live.bar : null,
  };
}
