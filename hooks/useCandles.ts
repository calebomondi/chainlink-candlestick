"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { mergeCandles } from "@/lib/normalize";
import type { Candle } from "@/lib/providers/types";
import type { Timeframe } from "@/lib/timeframes";

export type CandlesStatus = "loading" | "ready" | "error";

export interface CandlesState {
  status: CandlesStatus;
  candles: Candle[];
  hasMore: boolean;
  error: string | null;
  /** `${symbol}|${tf}` the data belongs to. */
  key: string;
}

interface CandlesResponse {
  candles: Candle[];
  hasMore: boolean;
}

// Per (symbol, tf) series already loaded this session, so switching back is instant (PLAN.md §5.2).
const seriesCache = new Map<string, CandlesResponse>();

async function fetchLatest(symbol: string, tf: Timeframe, signal: AbortSignal): Promise<CandlesResponse> {
  const res = await fetch(`/api/candles?symbol=${encodeURIComponent(symbol)}&tf=${tf}`, { signal });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(body?.message ?? `Request failed (${res.status})`);
  return body as CandlesResponse;
}

function initialState(key: string): CandlesState {
  const cached = seriesCache.get(key);
  return cached
    ? { status: "ready", ...cached, error: null, key }
    : { status: "loading", candles: [], hasMore: true, error: null, key };
}

export function useCandles(symbol: string, tf: Timeframe): CandlesState & { reload: () => void } {
  const key = `${symbol}|${tf}`;
  const [state, setState] = useState<CandlesState>(() => initialState(key));
  const [attempt, setAttempt] = useState(0);
  const requestId = useRef(0);

  // Symbol or timeframe changed: show cached bars (or loading) right away, during render.
  let current = state;
  if (state.key !== key) {
    current = initialState(key);
    setState(current);
  }

  useEffect(() => {
    const id = ++requestId.current;
    const controller = new AbortController();

    // Refresh the tail even when cached (PLAN.md §5.2).
    fetchLatest(symbol, tf, controller.signal)
      .then((fresh) => {
        if (id !== requestId.current) return; // stale response (race guard)
        const prev = seriesCache.get(key);
        const merged: CandlesResponse = prev
          ? { candles: mergeCandles(prev.candles, fresh.candles), hasMore: prev.hasMore }
          : fresh;
        seriesCache.set(key, merged);
        setState({ status: "ready", ...merged, error: null, key });
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted || id !== requestId.current) return;
        const message = err instanceof Error ? err.message : "Failed to load candles";
        // Keep showing cached bars if we have them.
        setState((s) => (s.key === key && s.candles.length > 0 ? s : { status: "error", candles: [], hasMore: false, error: message, key }));
      });

    return () => controller.abort();
  }, [symbol, tf, key, attempt]);

  const reload = useCallback(() => {
    setState(initialState(key));
    setAttempt((n) => n + 1);
  }, [key]);

  return { ...current, reload };
}
