"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { mergeCandles } from "@/lib/normalize";
import type { Candle } from "@/lib/providers/types";
import { bucketStart, TF_CONFIG, type Timeframe } from "@/lib/timeframes";

export type CandlesStatus = "loading" | "ready" | "error";

export interface CandlesState {
  status: CandlesStatus;
  candles: Candle[];
  hasMore: boolean;
  error: string | null;
  /** `${symbol}|${tf}` the data belongs to. */
  key: string;
  loadingOlder: boolean;
}

interface CandlesResponse {
  candles: Candle[];
  hasMore: boolean;
}

/** Refetch the closed bars this long after each bar closes; upstream history refreshes every minute (PLAN.md §5.3). */
export const RECONCILE_DELAY_MS = 70_000;
/** Refresh the tail when a tab comes back after being hidden this long (PLAN.md §5.5). */
const HIDDEN_REFRESH_MS = 60_000;

// Per (symbol, tf) series already loaded this session, so switching back is instant (PLAN.md §5.2).
const seriesCache = new Map<string, CandlesResponse>();

async function fetchCandles(symbol: string, tf: Timeframe, range: { from?: number; to?: number }, signal?: AbortSignal): Promise<CandlesResponse> {
  const params = new URLSearchParams({ symbol, tf });
  if (range.from !== undefined) params.set("from", String(range.from));
  if (range.to !== undefined) params.set("to", String(range.to));
  const res = await fetch(`/api/candles?${params}`, { signal });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(body?.message ?? `Request failed (${res.status})`);
  return body as CandlesResponse;
}

function initialState(key: string): CandlesState {
  const cached = seriesCache.get(key);
  return cached
    ? { status: "ready", ...cached, error: null, key, loadingOlder: false }
    : { status: "loading", candles: [], hasMore: true, error: null, key, loadingOlder: false };
}

export interface UseCandles extends CandlesState {
  reload: () => void;
  /** Fetch one window of bars before the oldest loaded bar (PLAN.md §5.4). */
  loadOlder: () => void;
}

export function useCandles(symbol: string, tf: Timeframe): UseCandles {
  const key = `${symbol}|${tf}`;
  const [state, setState] = useState<CandlesState>(() => initialState(key));
  const [attempt, setAttempt] = useState(0);
  const requestId = useRef(0);
  const keyRef = useRef(key);
  const olderInFlight = useRef<string | null>(null);

  // Symbol or timeframe changed: show cached bars (or loading) right away, during render.
  let current = state;
  if (state.key !== key) {
    current = initialState(key);
    setState(current);
  }

  useEffect(() => {
    keyRef.current = key;
  }, [key]);

  /** Merge bars into the cached series for `forKey` and show them if that series is still current. */
  const commit = useCallback((forKey: string, fresh: Candle[], hasMore?: boolean) => {
    const prev = seriesCache.get(forKey);
    const merged: CandlesResponse = {
      candles: prev ? mergeCandles(prev.candles, fresh) : fresh,
      hasMore: hasMore ?? prev?.hasMore ?? true,
    };
    seriesCache.set(forKey, merged);
    if (keyRef.current === forKey) {
      setState((s) => ({ ...s, status: "ready", ...merged, error: null, key: forKey }));
    }
  }, []);

  // Initial load / tail refresh for the current series.
  useEffect(() => {
    const id = ++requestId.current;
    const controller = new AbortController();
    fetchCandles(symbol, tf, {}, controller.signal)
      .then((fresh) => {
        if (id !== requestId.current) return; // stale response (race guard)
        const prev = seriesCache.get(key);
        // Keep the older history we've already paged in; take hasMore from the first load only.
        commit(key, fresh.candles, prev ? prev.hasMore : fresh.hasMore);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted || id !== requestId.current) return;
        const message = err instanceof Error ? err.message : "Failed to load candles";
        // Keep showing cached bars if we have them.
        setState((s) =>
          s.key === key && s.candles.length > 0 ? s : { status: "error", candles: [], hasMore: false, error: message, key, loadingOlder: false },
        );
      });
    return () => controller.abort();
  }, [symbol, tf, key, attempt, commit]);

  /** Refetch bars from `from` to now and merge them (reconciliation, tab refresh). */
  const refreshTail = useCallback(
    (from: number) => {
      const forKey = key;
      fetchCandles(symbol, tf, { from: Math.floor(from) })
        .then((r) => commit(forKey, r.candles))
        .catch(() => {
          // Best effort; the next refresh or live ticks will catch up.
        });
    },
    [symbol, tf, key, commit],
  );

  // Reconciliation: ~70s after each bar closes, replace our tick-built bars with the official ones.
  useEffect(() => {
    if (current.status !== "ready") return;
    const sec = TF_CONFIG[tf].seconds;
    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => {
      const nowSec = Date.now() / 1000;
      // The bar that closed most recently, and when it's due for a refetch.
      let closedAt = bucketStart(nowSec, sec);
      if (nowSec * 1000 >= closedAt * 1000 + RECONCILE_DELAY_MS) closedAt += sec;
      const due = closedAt * 1000 + RECONCILE_DELAY_MS;
      timer = setTimeout(() => {
        refreshTail(closedAt - 2 * sec);
        schedule();
      }, due - Date.now());
    };
    schedule();
    return () => clearTimeout(timer);
  }, [current.status, tf, refreshTail]);

  // Browsers throttle hidden tabs, so ticks may have been missed: refetch when we come back.
  useEffect(() => {
    let hiddenAt: number | null = null;
    const onChange = () => {
      if (document.visibilityState === "hidden") {
        hiddenAt = Date.now();
      } else if (hiddenAt !== null && Date.now() - hiddenAt > HIDDEN_REFRESH_MS) {
        hiddenAt = null;
        setAttempt((n) => n + 1);
      }
    };
    document.addEventListener("visibilitychange", onChange);
    return () => document.removeEventListener("visibilitychange", onChange);
  }, []);

  const loadOlder = useCallback(() => {
    const forKey = key;
    const series = seriesCache.get(forKey);
    const oldest = series?.candles[0];
    if (!series || !oldest || !series.hasMore || olderInFlight.current === forKey) return;
    olderInFlight.current = forKey;
    setState((s) => (s.key === forKey ? { ...s, loadingOlder: true } : s));

    // A full chunk window, so an empty answer really means the start of the data.
    const to = oldest.time - 1;
    const from = to - TF_CONFIG[tf].chunkWindow;
    fetchCandles(symbol, tf, { from, to })
      .then((r) => commit(forKey, r.candles, r.hasMore && r.candles.length > 0))
      .catch(() => {
        // Leave hasMore as is; scrolling again retries.
      })
      .finally(() => {
        olderInFlight.current = null;
        setState((s) => (s.key === forKey ? { ...s, loadingOlder: false } : s));
      });
  }, [symbol, tf, key, commit]);

  const reload = useCallback(() => {
    setState(initialState(key));
    setAttempt((n) => n + 1);
  }, [key]);

  return { ...current, reload, loadOlder };
}
