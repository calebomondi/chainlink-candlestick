import type { Timeframe } from "@/lib/timeframes";

/** One OHLC bar. `time` is the bar's open time in unix seconds. Prices are unscaled. */
export interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

export interface SymbolInfo {
  symbol: string;
  base: string;
  quote: string;
  group: string;
}

/** A live price update. `time` is unix seconds (may be fractional). Price is unscaled. */
export interface Tick {
  symbol: string;
  price: number;
  time: number;
}

export type StreamStatus = "live" | "reconnecting" | "stale";

export interface PriceProvider {
  readonly name: "mock" | "chainlink";
  groups(): Promise<string[]>;
  symbols(group?: string): Promise<SymbolInfo[]>;
  /**
   * Bars whose open time is in the inclusive range [from, to].
   * One upstream request: the range must fit the timeframe's window limit.
   */
  history(symbol: string, tf: Timeframe, from: number, to: number): Promise<Candle[]>;
  /** Start receiving ticks for `symbols`. Returns an unsubscribe function. */
  subscribe(symbols: string[], onTick: (tick: Tick) => void, onStatus: (status: StreamStatus) => void): () => void;
}

export type ProviderErrorCode = "bad_request" | "window_too_large" | "unauthorized" | "unknown_symbol" | "upstream_error";

/** Error with an HTTP-ish status so API routes can map it (PLAN.md §4.2). */
export class ProviderError extends Error {
  constructor(
    readonly status: number,
    readonly code: ProviderErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "ProviderError";
  }
}
