import { normalizeRows, zipSymbolInfo, type RawSymbolInfo } from "@/lib/normalize";
import { TF_CONFIG, type Timeframe } from "@/lib/timeframes";
import { ProviderError, type Candle, type PriceProvider, type StreamStatus, type SymbolInfo, type Tick } from "../types";
import { openUpstream, type UpstreamOptions } from "./stream";
import { TokenManager, type ChainlinkConfig } from "./token";

const REQUEST_TIMEOUT_MS = 15_000;

export interface ChainlinkProviderOptions {
  fetchFn?: typeof fetch;
  now?: () => number;
  /** Overrides for the upstream stream (timeouts, backoff), mainly for tests. */
  stream?: Partial<Pick<UpstreamOptions, "watchdogMs" | "staleMs" | "backoffMinMs" | "backoffMaxMs" | "log">>;
}

/** Map an upstream HTTP status to our error type (PLAN.md §4.2). */
function upstreamError(status: number, path: string): ProviderError {
  if (status === 400) return new ProviderError(400, "bad_request", `Chainlink rejected the request to ${path} (400)`);
  if (status === 401) return new ProviderError(401, "unauthorized", `Chainlink rejected our token for ${path} (401)`);
  if (status === 404) return new ProviderError(404, "unknown_symbol", `Chainlink doesn't know this symbol (${path}, 404)`);
  return new ProviderError(502, "upstream_error", `Chainlink returned ${status} for ${path}`);
}

/** Response bodies put data under `d` for some endpoints and at the top level for others. */
function payload(body: unknown): Record<string, unknown> {
  if (!body || typeof body !== "object") return {};
  const b = body as Record<string, unknown>;
  return b.d && typeof b.d === "object" ? (b.d as Record<string, unknown>) : b;
}

/** Real Chainlink Data Streams Candlestick API provider (PLAN.md §8, phase 6). */
export class ChainlinkProvider implements PriceProvider {
  readonly name = "chainlink" as const;
  readonly tokens: TokenManager;
  private readonly fetchFn: typeof fetch;

  constructor(
    private readonly config: ChainlinkConfig,
    private readonly opts: ChainlinkProviderOptions = {},
  ) {
    this.fetchFn = opts.fetchFn ?? fetch;
    this.tokens = new TokenManager(config, this.fetchFn, opts.now);
  }

  private async get(path: string, params: Record<string, string> = {}): Promise<Record<string, unknown>> {
    const qs = new URLSearchParams(params).toString();
    const url = `${this.config.baseUrl}${path}${qs ? `?${qs}` : ""}`;
    let res: Response;
    try {
      res = await this.tokens.fetchWithAuth(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS), headers: { Accept: "application/json" } });
    } catch (err) {
      if (err instanceof ProviderError) throw err;
      throw new ProviderError(502, "upstream_error", `Chainlink request to ${path} failed: ${(err as Error).message}`);
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      throw upstreamError(res.status, path);
    }
    const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body) throw new ProviderError(502, "upstream_error", `Chainlink returned invalid JSON for ${path}`);
    if (typeof body.s === "string" && body.s !== "ok") {
      throw new ProviderError(502, "upstream_error", `Chainlink returned status "${body.s}" for ${path}`);
    }
    return body;
  }

  async groups(): Promise<string[]> {
    const groups = payload(await this.get("/api/v1/groups")).groups;
    if (!Array.isArray(groups)) return [];
    // Documented as [{ id: "crypto" }, …]; accept plain strings too.
    return groups.map((g) => (typeof g === "string" ? g : (g as { id?: unknown })?.id)).filter((g): g is string => typeof g === "string" && g !== "");
  }

  async symbols(group?: string): Promise<SymbolInfo[]> {
    if (group === undefined) {
      const all = await Promise.all((await this.groups()).map((g) => this.symbols(g)));
      return all.flat();
    }
    const body = await this.get("/api/v1/symbol_info", { group });
    return zipSymbolInfo(payload(body) as RawSymbolInfo, group);
  }

  async history(symbol: string, tf: Timeframe, from: number, to: number): Promise<Candle[]> {
    const cfg = TF_CONFIG[tf];
    if (to - from > cfg.maxWindow) {
      // Caught before it costs an upstream request; the chunker should never let this happen.
      throw new ProviderError(400, "window_too_large", `Window exceeds ${cfg.maxWindow}s for ${tf}`);
    }
    const body = await this.get("/api/v1/history/rows", {
      symbol,
      resolution: cfg.resolution,
      from: String(from),
      to: String(to),
    });
    return normalizeRows(body.candles ?? payload(body).candles);
  }

  subscribe(symbols: string[], onTick: (tick: Tick) => void, onStatus: (status: StreamStatus) => void): () => void {
    return openUpstream({
      baseUrl: this.config.baseUrl,
      tokens: this.tokens,
      symbols,
      onTick,
      onStatus,
      ...this.opts.stream,
    });
  }
}

/** Read and validate Chainlink settings from the environment. */
export function chainlinkConfigFromEnv(env: Record<string, string | undefined> = process.env): ChainlinkConfig {
  const baseUrl = (env.CHAINLINK_API_BASE ?? "").trim().replace(/\/+$/, "");
  const userId = (env.CHAINLINK_USER_ID ?? "").trim();
  const apiKey = (env.CHAINLINK_API_KEY ?? "").trim();
  const missing = [!baseUrl && "CHAINLINK_API_BASE", !userId && "CHAINLINK_USER_ID", !apiKey && "CHAINLINK_API_KEY"].filter(Boolean);
  if (missing.length > 0) {
    throw new Error(`PRICE_PROVIDER=chainlink needs ${missing.join(", ")}. See .env.example.`);
  }
  if (!/^https?:\/\//.test(baseUrl)) throw new Error("CHAINLINK_API_BASE must be an http(s) URL");
  return { baseUrl, userId, apiKey };
}
