/** Small in-memory LRU with per-entry TTL. Process-local; fine for one long-running Node server. */
export class TtlLru<V> {
  private readonly map = new Map<string, { value: V; expires: number }>();

  constructor(
    private readonly maxEntries: number,
    private readonly now: () => number = Date.now,
  ) {}

  get(key: string): V | undefined {
    const hit = this.map.get(key);
    if (!hit) return undefined;
    if (hit.expires <= this.now()) {
      this.map.delete(key);
      return undefined;
    }
    // Refresh recency.
    this.map.delete(key);
    this.map.set(key, hit);
    return hit.value;
  }

  set(key: string, value: V, ttlMs: number): void {
    this.map.delete(key);
    this.map.set(key, { value, expires: this.now() + ttlMs });
    while (this.map.size > this.maxEntries) {
      this.map.delete(this.map.keys().next().value!);
    }
  }

  clear(): void {
    this.map.clear();
  }
}

/**
 * Memoize an async loader per key: concurrent callers share one in-flight
 * promise, successful results are cached for `ttlMs`, failures aren't cached.
 */
export function cachedLoader<V>(cache: TtlLru<V>, ttlMs: (value: V) => number) {
  const inflight = new Map<string, Promise<V>>();
  return async (key: string, load: () => Promise<V>): Promise<V> => {
    const hit = cache.get(key);
    if (hit !== undefined) return hit;
    let p = inflight.get(key);
    if (!p) {
      p = load()
        .then((value) => {
          cache.set(key, value, ttlMs(value));
          return value;
        })
        .finally(() => inflight.delete(key));
      inflight.set(key, p);
    }
    return p;
  };
}
