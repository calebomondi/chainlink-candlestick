import type { PriceProvider, StreamStatus, Tick } from "@/lib/providers/types";

export interface HubClient {
  onTick: (tick: Tick) => void;
  onStatus: (status: StreamStatus) => void;
}

export interface StreamHubOptions {
  /** Wait this long before resubscribing upstream to add symbols, to batch bursts of joins. */
  growDebounceMs?: number;
  /**
   * Wait this long before resubscribing to drop symbols nobody watches (or to close
   * the upstream entirely). Dropping isn't urgent — extra ticks are just filtered —
   * and waiting avoids churn when a viewer switches symbols back and forth.
   */
  shrinkDelayMs?: number;
}

/**
 * One upstream subscription per process, fanned out to every browser connection
 * (PLAN.md §2, §4.3). The upstream symbol list is the union of what clients watch.
 * Only adding a symbol forces an upstream reconnect; removals are applied lazily.
 */
export class StreamHub {
  private readonly clients = new Map<HubClient, Set<string>>();
  private upstreamSymbols = new Set<string>();
  private unsubscribeUpstream: (() => void) | null = null;
  private status: StreamStatus = "reconnecting";
  private growTimer: ReturnType<typeof setTimeout> | null = null;
  private shrinkTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly growDebounceMs: number;
  private readonly shrinkDelayMs: number;

  constructor(
    private readonly provider: PriceProvider,
    opts: StreamHubOptions = {},
  ) {
    this.growDebounceMs = opts.growDebounceMs ?? 250;
    this.shrinkDelayMs = opts.shrinkDelayMs ?? 30_000;
  }

  /** Register a client for `symbols`. Returns a function that removes it. */
  add(symbols: string[], client: HubClient): () => void {
    this.clients.set(client, new Set(symbols));
    // Tell the newcomer where things stand. Before the upstream is up, that's "reconnecting".
    client.onStatus(this.unsubscribeUpstream && this.covers(symbols) ? this.status : "reconnecting");
    this.reconcile();
    return () => {
      if (this.clients.delete(client)) this.reconcile();
    };
  }

  /** Symbols currently requested from upstream (for tests and diagnostics). */
  get subscribedSymbols(): string[] {
    return [...this.upstreamSymbols].sort();
  }

  get clientCount(): number {
    return this.clients.size;
  }

  /** Close the upstream and forget all clients. */
  close(): void {
    this.clearTimers();
    this.unsubscribeUpstream?.();
    this.unsubscribeUpstream = null;
    this.upstreamSymbols = new Set();
    this.clients.clear();
  }

  private wanted(): Set<string> {
    const all = new Set<string>();
    for (const syms of this.clients.values()) for (const s of syms) all.add(s);
    return all;
  }

  private covers(symbols: Iterable<string>): boolean {
    for (const s of symbols) if (!this.upstreamSymbols.has(s)) return false;
    return true;
  }

  private reconcile(): void {
    const wanted = this.wanted();
    const missing = !this.unsubscribeUpstream || !this.covers(wanted);

    if (wanted.size > 0 && missing) {
      if (this.shrinkTimer) clearTimeout(this.shrinkTimer);
      this.shrinkTimer = null;
      if (!this.growTimer) {
        this.growTimer = setTimeout(() => {
          this.growTimer = null;
          this.resubscribe();
        }, this.growDebounceMs);
      }
      return;
    }

    const hasExtras = [...this.upstreamSymbols].some((s) => !wanted.has(s));
    if (!hasExtras && this.shrinkTimer) {
      // Whatever we were going to drop is wanted again.
      clearTimeout(this.shrinkTimer);
      this.shrinkTimer = null;
    }
    if (hasExtras && !this.shrinkTimer) {
      this.shrinkTimer = setTimeout(() => {
        this.shrinkTimer = null;
        this.resubscribe();
      }, this.shrinkDelayMs);
    }
  }

  private resubscribe(): void {
    const wanted = this.wanted();
    const unchanged = wanted.size === this.upstreamSymbols.size && this.covers(wanted);
    if (unchanged && this.unsubscribeUpstream) return;
    this.unsubscribeUpstream?.();
    this.unsubscribeUpstream = null;
    this.upstreamSymbols = wanted;
    if (wanted.size === 0) return;

    this.setStatus("reconnecting");
    this.unsubscribeUpstream = this.provider.subscribe(
      [...wanted].sort(),
      (tick) => {
        for (const [client, syms] of this.clients) {
          if (syms.has(tick.symbol)) client.onTick(tick);
        }
      },
      (status) => this.setStatus(status),
    );
    // A client may have joined with a new symbol while we were connecting.
    this.reconcile();
  }

  private setStatus(status: StreamStatus): void {
    if (status === this.status) return;
    this.status = status;
    for (const client of this.clients.keys()) client.onStatus(status);
  }

  private clearTimers(): void {
    if (this.growTimer) clearTimeout(this.growTimer);
    if (this.shrinkTimer) clearTimeout(this.shrinkTimer);
    this.growTimer = this.shrinkTimer = null;
  }
}

const hubs = globalThis as typeof globalThis & { __streamHubs?: WeakMap<PriceProvider, StreamHub> };

/** The process-wide hub for a provider (survives dev hot reloads). */
export function getStreamHub(provider: PriceProvider): StreamHub {
  const map = (hubs.__streamHubs ??= new WeakMap());
  let hub = map.get(provider);
  if (!hub) map.set(provider, (hub = new StreamHub(provider)));
  return hub;
}
