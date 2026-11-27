/**
 * Mock price provider (PLAN.md §6).
 *
 * Prices come from a deterministic, random-access "random walk": log-price is a
 * sum of value-noise octaves (periods 1s … ~2 years) with amplitudes scaled like
 * Brownian motion (∝ √period). Any second's price can be computed directly, so:
 *   - history is identical across reloads and consistent across timeframes,
 *   - live ticks continue the same path the history was built from.
 *
 * It returns upstream-shaped data (1e18-scaled rows, newest first; parallel-array
 * symbol info; raw stream messages) and runs it through the real normalizers, and
 * it enforces the same per-request window limits as the real API.
 */
import { normalizeRows, normalizeStreamMessage, PRICE_SCALE, zipSymbolInfo, type RawCandleRow } from "@/lib/normalize";
import { TF_CONFIG, type Timeframe } from "@/lib/timeframes";
import { ProviderError, type Candle, type PriceProvider, type StreamStatus, type SymbolInfo, type Tick } from "../types";

interface MockSymbol {
  symbol: string;
  base: string;
  quote: string;
  group: "crypto" | "forex" | "equities";
  /** Typical price level. */
  price: number;
  /** Approximate daily volatility of log-price. */
  dailyVol: number;
}

export const MOCK_SYMBOLS: readonly MockSymbol[] = [
  { symbol: "BTCUSD", base: "BTC", quote: "USD", group: "crypto", price: 95_000, dailyVol: 0.03 },
  { symbol: "ETHUSD", base: "ETH", quote: "USD", group: "crypto", price: 3_500, dailyVol: 0.035 },
  { symbol: "SOLUSD", base: "SOL", quote: "USD", group: "crypto", price: 180, dailyVol: 0.045 },
  { symbol: "LINKUSD", base: "LINK", quote: "USD", group: "crypto", price: 20, dailyVol: 0.045 },
  { symbol: "EURUSD", base: "EUR", quote: "USD", group: "forex", price: 1.08, dailyVol: 0.005 },
  { symbol: "USDJPY", base: "USD", quote: "JPY", group: "forex", price: 150, dailyVol: 0.006 },
  { symbol: "AAPL", base: "AAPL", quote: "USD", group: "equities", price: 230, dailyVol: 0.015 },
  { symbol: "NVDA", base: "NVDA", quote: "USD", group: "equities", price: 140, dailyVol: 0.025 },
];

export const MOCK_GROUPS = ["crypto", "forex", "equities"] as const;

/** No mock data exists before this time (2025-01-01T00:00:00Z), so "load older" has an end. */
export const MOCK_DATA_START = 1_735_689_600;

const DAY = 86_400;
const OCTAVES = 24; // periods 2^0 … 2^23 seconds (~97 days); longer periods let prices drift unrealistically far
/** Calibrates octave amplitudes so the path's daily volatility is near `dailyVol` (measured). */
const AMPLITUDE_SCALE = 0.78;
/** Aim for about this many price samples per bar (minimum spacing one minute). */
const SAMPLES_PER_BAR = 48;

// ---------------------------------------------------------------------------
// Deterministic noise

function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** Uniform value in [-1, 1] for an integer lattice point. */
function lattice(seed: number, octave: number, index: number): number {
  let h = seed ^ Math.imul(octave + 1, 0x9e3779b1);
  h = Math.imul(h ^ (index | 0), 0x85ebca6b);
  h ^= Math.floor(index / 4294967296); // high bits, for very large indices
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  h ^= h >>> 16;
  return ((h >>> 0) / 4294967295) * 2 - 1;
}

const seeds = new Map<string, number>();
function seedFor(symbol: string): number {
  let s = seeds.get(symbol);
  if (s === undefined) seeds.set(symbol, (s = hashString(symbol)));
  return s;
}

/** Price of `sym` at unix second `t`. Pure function of (symbol, t). */
export function mockPrice(sym: MockSymbol, t: number): number {
  const seed = seedFor(sym.symbol);
  let logDev = 0;
  for (let k = 0; k < OCTAVES; k++) {
    const period = 2 ** k;
    const x = t / period;
    const i = Math.floor(x);
    const f = x - i;
    const s = f * f * (3 - 2 * f); // smoothstep
    const v = lattice(seed, k, i) * (1 - s) + lattice(seed, k, i + 1) * s;
    logDev += v * sym.dailyVol * Math.sqrt(period / DAY) * AMPLITUDE_SCALE;
  }
  return sym.price * Math.exp(logDev);
}

// ---------------------------------------------------------------------------
// Market hours. Like the real API (PLAN.md §9.8), closed periods still produce
// bars and ticks, frozen at the last traded price: flat bars (o=h=l=c).

export function isMarketOpen(group: MockSymbol["group"], t: number): boolean {
  if (group === "crypto") return true;
  const d = new Date(t * 1000);
  const day = d.getUTCDay(); // 0 = Sunday
  const minutes = d.getUTCHours() * 60 + d.getUTCMinutes();
  if (group === "forex") {
    // Closed Friday 22:00 UTC → Sunday 22:00 UTC.
    if (day === 6) return false;
    if (day === 5 && minutes >= 22 * 60) return false;
    if (day === 0 && minutes < 22 * 60) return false;
    return true;
  }
  // equities: Mon–Fri 13:30–20:00 UTC
  return day >= 1 && day <= 5 && minutes >= 13 * 60 + 30 && minutes < 20 * 60;
}


/**
 * The last whole minute at or before `t` when the market was open. Equals `t`
 * (to the minute) while open. Used to freeze prices during closed hours.
 */
export function lastOpenMinute(group: MockSymbol["group"], t: number): number {
  const minute = Math.floor(t / 60) * 60;
  if (isMarketOpen(group, minute)) return minute;
  const dayStart = Math.floor(t / DAY) * DAY;
  if (group === "forex") {
    // Only closed Fri 22:00 → Sun 22:00: the last open minute is Friday 21:59.
    const daysSinceFriday = (new Date(dayStart * 1000).getUTCDay() - 5 + 7) % 7;
    return dayStart - daysSinceFriday * DAY + 22 * 3600 - 60;
  }
  // equities: the most recent weekday 19:59 at or before t.
  for (let k = 0; k <= 7; k++) {
    const ds = dayStart - k * DAY;
    const weekday = new Date(ds * 1000).getUTCDay();
    const close = ds + 20 * 3600 - 60;
    if (weekday >= 1 && weekday <= 5 && close <= t) return close;
  }
  return minute; // unreachable: some weekday close is always within 7 days
}

/** Price shown at `t`: live while open, frozen at the last traded price while closed. */
export function mockQuote(sym: MockSymbol, t: number): number {
  return isMarketOpen(sym.group, t) ? mockPrice(sym, t) : mockPrice(sym, lastOpenMinute(sym.group, t));
}

// ---------------------------------------------------------------------------
// Upstream-shaped data

function findSymbol(symbol: string): MockSymbol {
  const sym = MOCK_SYMBOLS.find((s) => s.symbol === symbol);
  if (!sym) throw new ProviderError(404, "unknown_symbol", `Unknown symbol: ${symbol}`);
  return sym;
}

/**
 * One bar from price samples within [start, end): every `step` seconds plus the
 * last minute before `end`, so the close is always current. If the market was
 * closed throughout, a flat bar at the last traded price, as the real API returns.
 */
function buildBar(sym: MockSymbol, start: number, end: number, step: number): RawCandleRow {
  let open = NaN;
  let high = -Infinity;
  let low = Infinity;
  let close = NaN;
  const lastSample = start + Math.floor((end - 1 - start) / 60) * 60;
  const sample = (t: number) => {
    if (!isMarketOpen(sym.group, t)) return;
    const p = mockPrice(sym, t);
    if (Number.isNaN(open)) open = p;
    if (p > high) high = p;
    if (p < low) low = p;
    close = p;
  };
  for (let t = start; t < lastSample; t += step) sample(t);
  sample(lastSample);
  if (Number.isNaN(open)) {
    const p = mockQuote(sym, end - 1) * PRICE_SCALE;
    return [start, p, p, p, p, 0];
  }
  return [start, open * PRICE_SCALE, high * PRICE_SCALE, low * PRICE_SCALE, close * PRICE_SCALE, 0];
}

/**
 * Upstream `/history/rows` equivalent: bars whose open time is in [from, to],
 * newest first, prices scaled by 1e18. Like the real history, the newest bar
 * only includes data up to the last whole minute.
 */
export function mockHistoryRows(symbol: string, tf: Timeframe, from: number, to: number, nowSec: number): RawCandleRow[] {
  const sym = findSymbol(symbol);
  const cfg = TF_CONFIG[tf];
  if (!Number.isInteger(from) || !Number.isInteger(to) || from > to) {
    throw new ProviderError(400, "bad_request", "from/to must be integers with from <= to");
  }
  if (to - from > cfg.maxWindow) {
    throw new ProviderError(400, "window_too_large", `Window exceeds ${cfg.maxWindow}s for ${tf}`);
  }

  const lastMinute = Math.floor(nowSec / 60) * 60;
  const first = Math.max(Math.ceil(from / cfg.seconds) * cfg.seconds, Math.ceil(MOCK_DATA_START / cfg.seconds) * cfg.seconds);
  const last = Math.min(to, lastMinute);
  const step = 60 * Math.max(1, Math.floor(cfg.seconds / 60 / SAMPLES_PER_BAR));
  const rows: RawCandleRow[] = [];
  for (let start = first; start <= last; start += cfg.seconds) {
    const end = Math.min(start + cfg.seconds, lastMinute + 1);
    rows.push(buildBar(sym, start, end, step));
  }
  return rows.reverse();
}

/** Upstream `/symbol_info?group=` equivalent (parallel arrays). */
export function mockSymbolInfo(group: string) {
  const syms = MOCK_SYMBOLS.filter((s) => s.group === group);
  return {
    s: "ok",
    symbol: syms.map((s) => s.symbol),
    currency: syms.map((s) => s.quote),
    "base-currency": syms.map((s) => s.base),
  };
}

/** Upstream `/streaming` tick message equivalent. */
export function mockStreamMessage(symbol: string, t: number) {
  const sym = findSymbol(symbol);
  return { f: "t", i: sym.symbol, fid: `0x${seedFor(sym.symbol).toString(16).padStart(8, "0")}`, p: mockQuote(sym, t) * PRICE_SCALE, t, s: 1 };
}

// ---------------------------------------------------------------------------
// Provider

export interface MockProviderOptions {
  /** Clock in milliseconds; injectable for tests. */
  now?: () => number;
  /** Tick interval in milliseconds. */
  tickIntervalMs?: number;
}

export class MockProvider implements PriceProvider {
  readonly name = "mock" as const;
  private readonly now: () => number;
  private readonly tickIntervalMs: number;

  constructor(opts: MockProviderOptions = {}) {
    this.now = opts.now ?? Date.now;
    this.tickIntervalMs = opts.tickIntervalMs ?? 1000;
  }

  async groups(): Promise<string[]> {
    return [...MOCK_GROUPS];
  }

  async symbols(group?: string): Promise<SymbolInfo[]> {
    const groups = group ? [group] : MOCK_GROUPS;
    return groups.flatMap((g) => zipSymbolInfo(mockSymbolInfo(g), g));
  }

  async history(symbol: string, tf: Timeframe, from: number, to: number): Promise<Candle[]> {
    return normalizeRows(mockHistoryRows(symbol, tf, from, to, Math.floor(this.now() / 1000)));
  }

  subscribe(symbols: string[], onTick: (tick: Tick) => void, onStatus: (status: StreamStatus) => void): () => void {
    const syms = [...new Set(symbols)].map(findSymbol);
    let stopped = false;

    const emit = () => {
      const t = Math.floor(this.now() / 1000);
      for (const sym of syms) {
        const msg = normalizeStreamMessage(mockStreamMessage(sym.symbol, t));
        if (msg?.type === "tick") onTick(msg.tick);
      }
    };

    queueMicrotask(() => {
      if (stopped) return;
      onStatus("live");
      emit();
    });
    const timer = setInterval(emit, this.tickIntervalMs);

    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }
}
