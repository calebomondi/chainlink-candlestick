import { split, type Window } from "@/lib/chunking";
import { mergeCandles } from "@/lib/normalize";
import type { Candle, PriceProvider } from "@/lib/providers/types";
import { TF_CONFIG, type Timeframe } from "@/lib/timeframes";
import { cachedLoader, TtlLru } from "./cache";

export interface CandlesResult {
  candles: Candle[];
  /** False once we've seen a full-size window with no data before the oldest bar. */
  hasMore: boolean;
}

/** Upper bound on one request's span, as a multiple of the TF's window (PLAN.md §4.2 abuse cap). */
export const MAX_SPAN_WINDOWS = 5;
/** Upstream history refreshes every minute; responses touching the present expire quickly. */
const LIVE_TTL_MS = 30_000;
const CLOSED_TTL_MS = 60 * 60 * 1000;
const CHUNK_CONCURRENCY = 2;

const cache = new TtlLru<CandlesResult>(500);

/** Run `fn` over `items` with at most `limit` in flight; results keep input order. */
async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

async function fetchRange(provider: PriceProvider, symbol: string, tf: Timeframe, from: number, to: number): Promise<CandlesResult> {
  const { chunkWindow } = TF_CONFIG[tf];
  const windows = split(from, to, chunkWindow);
  const chunks = await mapLimit(windows, CHUNK_CONCURRENCY, (w) => provider.history(symbol, tf, w.from, w.to));
  const candles = chunks.reduce<Candle[]>((acc, c) => mergeCandles(acc, c), []);
  return { candles, hasMore: !isEndOfData(windows[0], chunks[0], chunkWindow) };
}

/**
 * The oldest window being empty only proves we've reached the start of the data
 * if that window was full size. A short empty window (e.g. a 2-day load over an
 * equities weekend) doesn't.
 */
function isEndOfData(oldest: Window | undefined, bars: Candle[] | undefined, chunkWindow: number): boolean {
  if (!oldest || !bars) return true;
  return bars.length === 0 && oldest.to - oldest.from >= chunkWindow;
}

export interface CandlesQuery {
  symbol: string;
  tf: Timeframe;
  from: number;
  to: number;
  /** True when `from`/`to` were defaulted (the "latest bars" request). */
  isDefaultRange: boolean;
}

/**
 * Fetch, chunk, merge and cache candles for a validated query.
 * If the default (latest) range is empty, look back one more full window so a
 * closed market still shows its last session instead of "no data".
 */
export function createCandlesService(provider: PriceProvider, now: () => number = Date.now) {
  const load = cachedLoader(cache, (r: CandlesResult & { live?: boolean }) => (r.live ? LIVE_TTL_MS : CLOSED_TTL_MS));

  return async function getCandles(q: CandlesQuery): Promise<CandlesResult> {
    const { symbol, tf, from, to } = q;
    const nowSec = Math.floor(now() / 1000);
    const live = to >= nowSec - TF_CONFIG[tf].seconds - 120;
    // Default requests use the current time, which changes every second, so key them by TF only.
    const key = `${provider.name}|${symbol}|${tf}|${q.isDefaultRange ? "latest" : `${from}-${to}`}`;

    const result = await load(key, async () => {
      let r = await fetchRange(provider, symbol, tf, from, to);
      if (q.isDefaultRange && r.candles.length === 0) {
        const { chunkWindow } = TF_CONFIG[tf];
        r = await fetchRange(provider, symbol, tf, from - chunkWindow - 1, to);
      }
      return { ...r, live };
    });
    return { candles: result.candles, hasMore: result.hasMore };
  };
}

/** For tests. */
export function clearCandlesCache(): void {
  cache.clear();
}

const services = new WeakMap<PriceProvider, ReturnType<typeof createCandlesService>>();

/** One service per provider, so concurrent identical requests share a single upstream fetch. */
export function getCandlesService(provider: PriceProvider) {
  let s = services.get(provider);
  if (!s) services.set(provider, (s = createCandlesService(provider)));
  return s;
}
