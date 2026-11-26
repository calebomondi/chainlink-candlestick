import { NdjsonParser } from "@/lib/ndjson";
import { normalizeStreamMessage } from "@/lib/normalize";
import type { StreamStatus, Tick } from "../types";
import type { TokenManager } from "./token";

export interface UpstreamOptions {
  baseUrl: string;
  tokens: TokenManager;
  symbols: string[];
  onTick: (tick: Tick) => void;
  onStatus: (status: StreamStatus) => void;
  /** Reconnect if no bytes (ticks or heartbeats) arrive for this long. Upstream heartbeats every 5s. */
  watchdogMs?: number;
  /** Report "stale" if heartbeats arrive but no price ticks for this long. */
  staleMs?: number;
  backoffMinMs?: number;
  backoffMaxMs?: number;
  log?: (message: string) => void;
}

class UpstreamHttpError extends Error {
  constructor(readonly status: number) {
    super(`HTTP ${status}`);
  }
}

/**
 * Hold one `/api/v1/streaming` connection open for `symbols` (PLAN.md §4.3):
 * parse the chunked body incrementally, forward ticks, and reconnect with
 * exponential backoff + jitter (1s → 30s) when it drops, errors or goes silent.
 * Returns a function that closes it for good.
 */
export function openUpstream(opts: UpstreamOptions): () => void {
  const watchdogMs = opts.watchdogMs ?? 15_000;
  const staleMs = opts.staleMs ?? 60_000;
  const backoffMin = opts.backoffMinMs ?? 1_000;
  const backoffMax = opts.backoffMaxMs ?? 30_000;
  const log = opts.log ?? ((m: string) => console.warn(`[chainlink stream] ${m}`));
  const url = `${opts.baseUrl}/api/v1/streaming?symbol=${opts.symbols.map(encodeURIComponent).join(",")}`;

  let stopped = false;
  let controller: AbortController | null = null;
  let wake: (() => void) | null = null;
  let status: StreamStatus | null = null;

  const setStatus = (s: StreamStatus) => {
    if (s === status || stopped) return;
    status = s;
    opts.onStatus(s);
  };

  const sleep = (ms: number) =>
    new Promise<void>((resolve) => {
      const t = setTimeout(resolve, ms);
      wake = () => {
        clearTimeout(t);
        resolve();
      };
    });

  /** Read one connection until it ends, errors, or the watchdog aborts it. Returns true if any message arrived. */
  async function readConnection(body: ReadableStream<Uint8Array>, abort: AbortController): Promise<boolean> {
    const parser = new NdjsonParser((err) => log(`skipping unparseable message: ${(err as Error).message}`));
    const decoder = new TextDecoder();
    const reader = body.getReader();
    let gotMessage = false;
    let lastTickAt = Date.now();

    let watchdog = setTimeout(() => abort.abort(new Error("watchdog")), watchdogMs);
    const staleTimer = setInterval(() => {
      if (gotMessage && Date.now() - lastTickAt > staleMs) setStatus("stale");
    }, Math.min(staleMs, 5_000));

    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        clearTimeout(watchdog);
        watchdog = setTimeout(() => abort.abort(new Error("watchdog")), watchdogMs);

        for (const raw of parser.push(decoder.decode(value, { stream: true }))) {
          const msg = normalizeStreamMessage(raw);
          if (!msg) continue;
          if (!gotMessage) {
            gotMessage = true;
            setStatus("live");
          }
          if (msg.type === "tick") {
            lastTickAt = Date.now();
            setStatus("live");
            opts.onTick(msg.tick);
          }
        }
      }
    } finally {
      clearTimeout(watchdog);
      clearInterval(staleTimer);
      reader.releaseLock();
    }
    return gotMessage;
  }

  (async () => {
    let attempt = 0;
    while (!stopped) {
      const abort = new AbortController();
      controller = abort;
      let healthy = false;
      try {
        const res = await opts.tokens.fetchWithAuth(url, { signal: abort.signal, headers: { Accept: "application/json" } });
        if (!res.ok || !res.body) {
          await res.body?.cancel().catch(() => {});
          throw new UpstreamHttpError(res.status);
        }
        healthy = await readConnection(res.body, abort);
        if (!stopped) log("stream ended; reconnecting");
      } catch (err) {
        if (stopped) break;
        const reason = abort.signal.aborted ? "no data within watchdog window" : (err as Error).message;
        log(`stream error (${reason}); reconnecting`);
      }
      if (stopped) break;

      setStatus("reconnecting");
      if (healthy) attempt = 0;
      const base = Math.min(backoffMax, backoffMin * 2 ** attempt++);
      await sleep(base / 2 + Math.random() * (base / 2));
    }
  })();

  return () => {
    stopped = true;
    controller?.abort();
    wake?.();
  };
}
