"use client";

import { useEffect, useRef, useState } from "react";
import type { Tick } from "@/lib/providers/types";

/**
 * Connection state shown by the status dot.
 * - connecting: first connection attempt
 * - live: connected and the upstream feed is healthy
 * - reconnecting: our connection or the upstream is being re-established
 * - stale: connected, but the upstream reports no fresh data
 */
export type LiveStatus = "connecting" | "live" | "reconnecting" | "stale";

/** If nothing (tick, status or ping) arrives for this long, treat the connection as dead. */
const WATCHDOG_MS = 40_000;
const BACKOFF_MIN_MS = 1_000;
const BACKOFF_MAX_MS = 30_000;

/**
 * Subscribe to `/api/stream` for one symbol (PLAN.md §5.3). The stream is per
 * symbol, so changing timeframe doesn't reconnect. `onTick` may change between
 * renders without reconnecting.
 *
 * EventSource retries dropped connections by itself, but gives up for good on an
 * HTTP error; we then reconnect with exponential backoff and jitter. A watchdog
 * also recycles connections that go silent without erroring.
 */
export function useLiveTicks(symbol: string, onTick: (tick: Tick) => void): LiveStatus {
  const [state, setState] = useState<{ symbol: string; status: LiveStatus }>({ symbol, status: "connecting" });
  let current = state;
  if (state.symbol !== symbol) {
    current = { symbol, status: "connecting" };
    setState(current);
  }
  const onTickRef = useRef(onTick);
  useEffect(() => {
    onTickRef.current = onTick;
  });

  useEffect(() => {
    if (!symbol) return;
    let es: EventSource | null = null;
    let watchdog: ReturnType<typeof setTimeout> | undefined;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let attempt = 0;
    let disposed = false;
    const setStatus = (status: LiveStatus) => setState({ symbol, status });

    const armWatchdog = () => {
      clearTimeout(watchdog);
      watchdog = setTimeout(() => reconnect(), WATCHDOG_MS);
    };

    const reconnect = () => {
      es?.close();
      es = null;
      clearTimeout(watchdog);
      if (disposed) return;
      setStatus("reconnecting");
      const base = Math.min(BACKOFF_MAX_MS, BACKOFF_MIN_MS * 2 ** attempt++);
      retryTimer = setTimeout(connect, base / 2 + Math.random() * (base / 2));
    };

    const connect = () => {
      if (disposed) return;
      const source = new EventSource(`/api/stream?symbols=${encodeURIComponent(symbol)}`);
      es = source;
      armWatchdog();

      source.addEventListener("status", (e) => {
        armWatchdog();
        const s = JSON.parse((e as MessageEvent).data).status as LiveStatus;
        if (s === "live") attempt = 0;
        setStatus(s);
      });
      source.addEventListener("tick", (e) => {
        armWatchdog();
        const tick = JSON.parse((e as MessageEvent).data) as Tick;
        if (tick.symbol === symbol) onTickRef.current(tick);
      });
      source.addEventListener("ping", armWatchdog);
      source.onerror = () => {
        if (source.readyState === EventSource.CLOSED) reconnect();
        else setStatus("reconnecting"); // the browser is retrying on its own
      };
    };

    connect();

    // Browsers throttle background tabs; reconnect promptly when the tab comes back.
    const onVisible = () => {
      if (document.visibilityState === "visible" && (!es || es.readyState === EventSource.CLOSED)) {
        clearTimeout(retryTimer);
        attempt = 0;
        connect();
      }
    };
    document.addEventListener("visibilitychange", onVisible);

    return () => {
      disposed = true;
      clearTimeout(watchdog);
      clearTimeout(retryTimer);
      es?.close();
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [symbol]);

  return current.status;
}
