"use client";

import { CandlestickSeries, ColorType, createChart, CrosshairMode, type CandlestickData, type IChartApi, type ISeriesApi, type UTCTimestamp } from "lightweight-charts";
import { useEffect, useImperativeHandle, useRef, type Ref } from "react";
import type { LiveChartApi } from "@/hooks/useLiveBar";
import { formatCrosshairTime, formatTickMark } from "@/lib/chart-time";
import { priceFormatFor } from "@/lib/format";
import type { Candle } from "@/lib/providers/types";

export const CHART_COLORS = {
  background: "#0b0e11",
  text: "#c7ccd1",
  grid: "#1a1f26",
  border: "#2a313b",
  up: "#26a69a",
  down: "#ef5350",
} as const;

interface Props {
  candles: Candle[];
  /** Identifies the series (`symbol|tf`). A new key resets zoom and scroll to the latest bars. */
  seriesKey: string;
  /** Imperative handle for live updates. */
  ref?: Ref<LiveChartApi>;
  /** Called when the view scrolls within a few bars of the oldest loaded bar. */
  onReachStart?: () => void;
  /** Bar under the crosshair, or null when the pointer leaves. */
  onHover?: (bar: Candle | null) => void;
}

/** Load older history when fewer than this many bars remain left of the view (PLAN.md §5.4). */
const LOAD_OLDER_THRESHOLD = 20;

function toChartData(candles: Candle[]) {
  return candles.map((c) => ({ ...c, time: c.time as UTCTimestamp }));
}

/** Owns one Lightweight Charts instance for its lifetime (PLAN.md §5.1). */
export function CandleChart({ candles, seriesKey, ref, onReachStart, onHover }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const shownKey = useRef<string | null>(null);
  const precision = useRef<number | null>(null);
  /** Time of the newest bar on the chart; null while the chart has no data. */
  const lastTime = useRef<number | null>(null);
  const firstTime = useRef<number | null>(null);
  const callbacks = useRef({ onReachStart, onHover });
  useEffect(() => {
    callbacks.current = { onReachStart, onHover };
  });

  useImperativeHandle(
    ref,
    () => ({
      update(bar: Candle) {
        const series = seriesRef.current;
        // LWC throws when updating a bar older than the last one, and a lone bar
        // on an empty chart (still loading) would be misleading.
        if (!series || lastTime.current === null || bar.time < lastTime.current) return;
        series.update({ ...bar, time: bar.time as UTCTimestamp });
        lastTime.current = bar.time;
      },
    }),
    [],
  );

  // Create the chart once.
  useEffect(() => {
    const el = containerRef.current!;
    const chart = createChart(el, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: CHART_COLORS.background },
        textColor: CHART_COLORS.text,
        // TradingView attribution stays on (license requirement, PLAN.md §5.1).
        attributionLogo: true,
      },
      grid: { vertLines: { color: CHART_COLORS.grid }, horzLines: { color: CHART_COLORS.grid } },
      rightPriceScale: { borderColor: CHART_COLORS.border },
      timeScale: {
        borderColor: CHART_COLORS.border,
        timeVisible: true,
        secondsVisible: false,
        rightOffset: 6,
        tickMarkFormatter: formatTickMark,
      },
      localization: { timeFormatter: formatCrosshairTime },
      crosshair: { mode: CrosshairMode.Magnet },
    });
    const series = chart.addSeries(CandlestickSeries, {
      upColor: CHART_COLORS.up,
      downColor: CHART_COLORS.down,
      wickUpColor: CHART_COLORS.up,
      wickDownColor: CHART_COLORS.down,
      borderVisible: false,
    });
    chartRef.current = chart;
    seriesRef.current = series;

    chart.timeScale().subscribeVisibleLogicalRangeChange((range) => {
      if (range && firstTime.current !== null && range.from < LOAD_OLDER_THRESHOLD) callbacks.current.onReachStart?.();
    });
    chart.subscribeCrosshairMove((param) => {
      const d = param.time !== undefined ? (param.seriesData.get(series) as CandlestickData<UTCTimestamp> | undefined) : undefined;
      callbacks.current.onHover?.(d && "open" in d ? { time: d.time, open: d.open, high: d.high, low: d.low, close: d.close } : null);
    });

    return () => {
      chart.remove();
      chartRef.current = null;
      seriesRef.current = null;
      shownKey.current = null;
      lastTime.current = null;
      firstTime.current = null;
    };
  }, []);

  // Push data; reset the view when the series changes.
  useEffect(() => {
    const chart = chartRef.current;
    const series = seriesRef.current;
    if (!chart || !series) return;

    const last = candles.at(-1);
    if (last) {
      const fmt = priceFormatFor(last.close);
      if (fmt.precision !== precision.current) {
        precision.current = fmt.precision;
        series.applyOptions({ priceFormat: { type: "price", ...fmt } });
      }
    }

    // Prepending older bars needs no view adjustment: LWC anchors the view to the
    // newest bar, so the same bars stay on screen (covered by an e2e test).
    series.setData(toChartData(candles));
    lastTime.current = last ? last.time : null;
    firstTime.current = candles[0]?.time ?? null;
    if (shownKey.current !== seriesKey && candles.length > 0) {
      shownKey.current = seriesKey;
      chart.timeScale().resetTimeScale();
    }
  }, [candles, seriesKey]);

  return <div ref={containerRef} className="chart-canvas" data-testid="chart" data-bars={candles.length} />;
}
