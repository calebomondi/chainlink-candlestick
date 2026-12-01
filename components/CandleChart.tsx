"use client";

import {
  CandlestickSeries,
  ColorType,
  createChart,
  CrosshairMode,
  type CandlestickData,
  type IChartApi,
  type ISeriesApi,
  type UTCTimestamp,
} from "lightweight-charts";
import { useEffect, useImperativeHandle, useRef, type Ref } from "react";
import type { LiveChartApi } from "@/hooks/useLiveBar";
import { formatCrosshairTime, formatTickMark } from "@/lib/chart-time";
import { priceFormatFor, type PriceFormat } from "@/lib/format";
import type { Candle } from "@/lib/providers/types";
import type { TwapCandle } from "@/lib/twap";

export const CHART_COLORS = {
  background: "#0b0e11",
  text: "#c7ccd1",
  grid: "#1a1f26",
  border: "#2a313b",
  up: "#26a69a",
  down: "#ef5350",
  /** TWAP candles: amber, so they can't be mistaken for price candles (TWAP_CANDLES_PLAN.md §2.2). */
  twapUp: "#f0b90b",
  twapDown: "#8a6d1f",
} as const;

/** The TWAP pane's share of the chart height (price : TWAP). */
const PANE_STRETCH = { price: 3, twap: 1 } as const;
const TWAP_PANE = 1;

export interface TwapSeries {
  candles: TwapCandle[];
  /** The forming bar's TWAP candle, applied with `series.update`. */
  live: TwapCandle | null;
  /** Axis label, e.g. "TWAP" or "TWAP 20". */
  title: string;
}

interface Props {
  candles: Candle[];
  /** Identifies the series (`symbol|tf`). A new key resets zoom and scroll to the latest bars. */
  seriesKey: string;
  /** Imperative handle for live updates. */
  ref?: Ref<LiveChartApi>;
  /** Called when the view scrolls within a few bars of the oldest loaded bar. */
  onReachStart?: () => void;
  /** Bar under the crosshair (and its TWAP candle, if any), or null when the pointer leaves. */
  onHover?: (bar: Candle | null, twap: TwapCandle | null) => void;
  /** TWAP candles, drawn in a pane below the price; null or omitted removes the pane. */
  twap?: TwapSeries | null;
}

/** Load older history when fewer than this many bars remain left of the view (PLAN.md §5.4). */
const LOAD_OLDER_THRESHOLD = 20;

function toChartData(candles: Candle[]) {
  return candles.map((c) => ({ ...c, time: c.time as UTCTimestamp }));
}

/** Owns one Lightweight Charts instance for its lifetime (PLAN.md §5.1). */
export function CandleChart({ candles, seriesKey, ref, onReachStart, onHover, twap }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  /** Exists only while TWAP is on: removing it removes its pane. */
  const twapSeriesRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  /** Time of the newest TWAP candle on the chart; null while there are none. */
  const lastTwapTime = useRef<number | null>(null);
  const shownKey = useRef<string | null>(null);
  /** Price format applied to both series, from the newest price's magnitude. */
  const priceFormat = useRef<PriceFormat | null>(null);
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
        // Divider between the price and TWAP panes; dragging it resizes them.
        panes: { separatorColor: CHART_COLORS.border, separatorHoverColor: "rgba(199, 204, 209, 0.25)", enableResize: true },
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
    el.dataset.panes = String(chart.panes().length);

    chart.timeScale().subscribeVisibleLogicalRangeChange((range) => {
      if (range && firstTime.current !== null && range.from < LOAD_OLDER_THRESHOLD) callbacks.current.onReachStart?.();
    });
    chart.subscribeCrosshairMove((param) => {
      const d = param.time !== undefined ? (param.seriesData.get(series) as CandlestickData<UTCTimestamp> | undefined) : undefined;
      const twapSeries = twapSeriesRef.current;
      const t = param.time !== undefined && twapSeries ? (param.seriesData.get(twapSeries) as CandlestickData<UTCTimestamp> | undefined) : undefined;
      callbacks.current.onHover?.(
        d && "open" in d ? { time: d.time, open: d.open, high: d.high, low: d.low, close: d.close } : null,
        t && "open" in t ? { time: t.time, open: t.open, high: t.high, low: t.low, close: t.close } : null,
      );
    });

    return () => {
      chart.remove();
      chartRef.current = null;
      seriesRef.current = null;
      twapSeriesRef.current = null;
      lastTwapTime.current = null;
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
      if (fmt.precision !== priceFormat.current?.precision) {
        priceFormat.current = fmt;
        series.applyOptions({ priceFormat: { type: "price", ...fmt } });
        twapSeriesRef.current?.applyOptions({ priceFormat: { type: "price", ...fmt } });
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

  // Add the TWAP pane when TWAP turns on; remove it when it turns off. LWC drops a pane
  // once its last series is removed. Symbol/timeframe changes only reach the data effect.
  const twapOn = twap != null;
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    if (twapOn && !twapSeriesRef.current) {
      const s = chart.addSeries(
        CandlestickSeries,
        {
          upColor: CHART_COLORS.twapUp,
          downColor: CHART_COLORS.twapDown,
          wickUpColor: CHART_COLORS.twapUp,
          wickDownColor: CHART_COLORS.twapDown,
          borderVisible: false,
          priceLineVisible: false,
          lastValueVisible: true,
        },
        TWAP_PANE,
      );
      if (priceFormat.current) s.applyOptions({ priceFormat: { type: "price", ...priceFormat.current } });
      const panes = chart.panes();
      panes[0]?.setStretchFactor(PANE_STRETCH.price);
      panes[TWAP_PANE]?.setStretchFactor(PANE_STRETCH.twap);
      twapSeriesRef.current = s;
    } else if (!twapOn && twapSeriesRef.current) {
      chart.removeSeries(twapSeriesRef.current);
      twapSeriesRef.current = null;
      lastTwapTime.current = null;
    }
    containerRef.current!.dataset.panes = String(chart.panes().length);
  }, [twapOn]);

  // TWAP history. Declared after the effects above, so on the same commit it runs after
  // the price data is set and after the pane exists.
  const twapCandles = twap?.candles;
  const twapTitle = twap?.title;
  useEffect(() => {
    const s = twapSeriesRef.current;
    if (!s) return;
    const data = twapCandles ?? [];
    s.setData(data.map((c) => ({ ...c, time: c.time as UTCTimestamp })));
    s.applyOptions({ title: twapTitle ?? "" });
    lastTwapTime.current = data.at(-1)?.time ?? null;
  }, [twapCandles, twapTitle, twapOn]);

  // The forming TWAP candle. Same guard as price candles: LWC throws on updates older than the last bar.
  const twapLive = twap?.live;
  useEffect(() => {
    const s = twapSeriesRef.current;
    if (!s || !twapLive) return;
    if (lastTwapTime.current !== null && twapLive.time < lastTwapTime.current) return;
    s.update({ ...twapLive, time: twapLive.time as UTCTimestamp });
    lastTwapTime.current = twapLive.time;
  }, [twapLive]);

  return (
    <div
      ref={containerRef}
      className="chart-canvas"
      data-testid="chart"
      data-bars={candles.length}
      data-twap-points={twap ? twap.candles.length : 0}
    />
  );
}
