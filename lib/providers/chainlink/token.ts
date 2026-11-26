import { ProviderError } from "../types";

export interface ChainlinkConfig {
  /** e.g. https://priceapi.testnet-dataengine.chain.link (no trailing slash) */
  baseUrl: string;
  userId: string;
  apiKey: string;
}

type FetchFn = typeof fetch;

/** Refresh this long before the token's stated expiry (PLAN.md §1, quirk 5). */
const REFRESH_MARGIN_MS = 60_000;
/** Used when the response has no usable expiration. */
const FALLBACK_LIFETIME_MS = 5 * 60_000;
const AUTH_TIMEOUT_MS = 15_000;

/**
 * Caches the Candlestick API JWT (PLAN.md §4.1).
 * - Reuses the token until 60s before it expires.
 * - Concurrent callers share one in-flight authorize request.
 * - `fetchWithAuth` invalidates and retries once on a 401.
 * Credentials never appear in errors or logs.
 */
export class TokenManager {
  private token: string | null = null;
  /** When to stop reusing the token: 60s before expiry, or halfway for very short-lived tokens. */
  private refreshAt = 0;
  private inflight: Promise<string> | null = null;

  constructor(
    private readonly config: ChainlinkConfig,
    private readonly fetchFn: FetchFn = fetch,
    private readonly now: () => number = Date.now,
  ) {}

  async getToken(): Promise<string> {
    if (this.token && this.now() < this.refreshAt) return this.token;
    this.inflight ??= this.authorize().finally(() => {
      this.inflight = null;
    });
    return this.inflight;
  }

  /** Drop the cached token. Pass the rejected token so a newer one isn't discarded by a late 401. */
  invalidate(rejected?: string): void {
    if (rejected !== undefined && rejected !== this.token) return;
    this.token = null;
    this.refreshAt = 0;
  }

  /** Run an authenticated request; on 401, get a fresh token and retry once. */
  async fetchWithAuth(url: string, init: RequestInit = {}): Promise<Response> {
    const attempt = async () => {
      const token = await this.getToken();
      const headers = new Headers(init.headers);
      headers.set("Authorization", `Bearer ${token}`);
      return { token, res: await this.fetchFn(url, { ...init, headers }) };
    };
    const first = await attempt();
    if (first.res.status !== 401) return first.res;
    await first.res.body?.cancel().catch(() => {});
    this.invalidate(first.token);
    return (await attempt()).res;
  }

  private async authorize(): Promise<string> {
    let res: Response;
    try {
      res = await this.fetchFn(`${this.config.baseUrl}/api/v1/authorize`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ login: this.config.userId, password: this.config.apiKey }),
        signal: AbortSignal.timeout(AUTH_TIMEOUT_MS),
      });
    } catch (err) {
      throw new ProviderError(502, "upstream_error", `Chainlink authorize request failed: ${(err as Error).message}`);
    }

    const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (!res.ok) {
      // 401 = bad API key, 404 = unknown user id (docs). Both are configuration problems.
      const code = res.status === 401 || res.status === 404 ? "unauthorized" : "upstream_error";
      throw new ProviderError(res.status === 404 ? 401 : res.status, code, `Chainlink authorize failed (${res.status}). Check CHAINLINK_USER_ID / CHAINLINK_API_KEY.`);
    }

    // The docs show the token both under `d` and at the top level; accept either.
    const data = (body?.d && typeof body.d === "object" ? body.d : body) as Record<string, unknown> | null;
    const token = data?.access_token;
    if (typeof token !== "string" || token === "") {
      throw new ProviderError(502, "upstream_error", "Chainlink authorize response had no access_token");
    }
    const expiration = Number(data?.expiration);
    // `expiration` is a unix timestamp in seconds; tolerate milliseconds too.
    const expiresAt = Number.isFinite(expiration) && expiration > 0 ? (expiration > 1e11 ? expiration : expiration * 1000) : this.now() + FALLBACK_LIFETIME_MS;

    const lifetime = expiresAt - this.now();
    this.token = token;
    this.refreshAt = expiresAt - Math.min(REFRESH_MARGIN_MS, Math.max(0, lifetime / 2));
    return token;
  }
}
