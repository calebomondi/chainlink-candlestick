import type { Candle, SymbolInfo, Tick } from "@/lib/providers/types";

/** Upstream prices are fixed-point with 18 decimals (PLAN.md §1, quirk 1). */
export const PRICE_SCALE = 1e18;

/** Upstream row: [time, open, high, low, close, volume]. Volume is unused. */
export type RawCandleRow = [number, number, number, number, number, number?];

function toNumber(value: unknown): number {
  if (typeof value === "number") return value;
  if (typeof value === "string" && value.trim() !== "") return Number(value);
  return NaN;
}

/**
 * Upstream times are documented as unix seconds. If a value looks like
 * milliseconds (after year 2286 in seconds), convert it rather than plotting garbage.
 */
export function toUnixSeconds(value: unknown): number {
  const n = toNumber(value);
  return n > 1e11 ? n / 1000 : n;
}

export function scalePrice(value: unknown, scale = PRICE_SCALE): number {
  return toNumber(value) / scale;
}

/**
 * Sort ascending by time and drop duplicate times. On a duplicate, the entry that
 * appears later in the input wins, so callers can pass `[...older, ...newer]`.
 */
export function sortDedupe(candles: Candle[]): Candle[] {
  const byTime = new Map<number, Candle>();
  for (const c of candles) byTime.set(c.time, c);
  return [...byTime.values()].sort((a, b) => a.time - b.time);
}

/** Merge two series; bars in `newer` replace bars in `older` with the same time. */
export function mergeCandles(older: Candle[], newer: Candle[]): Candle[] {
  return sortDedupe([...older, ...newer]);
}

/**
 * Convert upstream `/history/rows` candles into chart-ready bars:
 * scaled prices, ascending order, no duplicates, malformed rows skipped.
 */
export function normalizeRows(rows: unknown, scale = PRICE_SCALE): Candle[] {
  if (!Array.isArray(rows)) return [];
  const out: Candle[] = [];
  for (const row of rows) {
    if (!Array.isArray(row) || row.length < 5) continue;
    const time = toUnixSeconds(row[0]);
    const open = scalePrice(row[1], scale);
    const high = scalePrice(row[2], scale);
    const low = scalePrice(row[3], scale);
    const close = scalePrice(row[4], scale);
    if (![time, open, high, low, close].every(Number.isFinite)) continue;
    out.push({ time: Math.floor(time), open, high, low, close });
  }
  return sortDedupe(out);
}

/** Upstream `/symbol_info` response: parallel arrays. */
export interface RawSymbolInfo {
  symbol?: unknown;
  currency?: unknown;
  "base-currency"?: unknown;
}

/** Zip the parallel arrays from `/symbol_info` into records. */
export function zipSymbolInfo(raw: RawSymbolInfo, group: string): SymbolInfo[] {
  const symbols = Array.isArray(raw.symbol) ? raw.symbol : [];
  const quotes = Array.isArray(raw.currency) ? raw.currency : [];
  const bases = Array.isArray(raw["base-currency"]) ? raw["base-currency"] : [];
  const out: SymbolInfo[] = [];
  symbols.forEach((symbol, i) => {
    if (typeof symbol !== "string" || symbol === "") return;
    out.push({
      symbol,
      base: typeof bases[i] === "string" ? bases[i] : "",
      quote: typeof quotes[i] === "string" ? quotes[i] : "",
      group,
    });
  });
  return out;
}

export type StreamMessage = { type: "tick"; tick: Tick } | { type: "heartbeat"; time: number };

/**
 * Interpret one parsed object from `/streaming`.
 * Price ticks: `{ f: "t", i: symbol, fid, p, t, s }`. Heartbeats: `{ heartbeat: t }`.
 * Returns null for anything else.
 */
export function normalizeStreamMessage(msg: unknown, scale = PRICE_SCALE): StreamMessage | null {
  if (typeof msg !== "object" || msg === null) return null;
  const m = msg as Record<string, unknown>;

  if ("heartbeat" in m) {
    const time = toUnixSeconds(m.heartbeat);
    return Number.isFinite(time) ? { type: "heartbeat", time } : null;
  }

  if (m.f === "t" && typeof m.i === "string") {
    const price = scalePrice(m.p, scale);
    const time = toUnixSeconds(m.t);
    if (!Number.isFinite(price) || !Number.isFinite(time)) return null;
    return { type: "tick", tick: { symbol: m.i, price, time } };
  }

  return null;
}
