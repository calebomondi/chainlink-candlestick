import { describe, expect, it, vi } from "vitest";
import { TokenManager } from "@/lib/providers/chainlink/token";
import { ProviderError } from "@/lib/providers/types";

const config = { baseUrl: "https://example.test", userId: "user", apiKey: "secret-key" };

/** Stub fetch: authorize returns tok-N expiring `lifetime`s from the fake clock; other URLs answer `status()`. */
function stub(opts: { lifetime?: number; shape?: "d" | "flat"; status?: () => number; authStatus?: number } = {}) {
  let clock = 1_750_000_000_000;
  let n = 0;
  const calls: { url: string; auth: string | null }[] = [];
  const fetchFn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    if (u.endsWith("/api/v1/authorize")) {
      if (opts.authStatus) return new Response(JSON.stringify({ s: "error" }), { status: opts.authStatus });
      n++;
      const data = { access_token: `tok-${n}`, expiration: Math.floor(clock / 1000) + (opts.lifetime ?? 3600) };
      return Response.json(opts.shape === "flat" ? { ...data, s: "ok" } : { s: "ok", d: data });
    }
    calls.push({ url: u, auth: new Headers(init?.headers).get("authorization") });
    return new Response("{}", { status: opts.status?.() ?? 200 });
  }) as unknown as typeof fetch;
  const tm = new TokenManager(config, fetchFn, () => clock);
  return {
    tm,
    calls,
    authorizeCount: () => n,
    advance: (ms: number) => (clock += ms),
  };
}

describe("TokenManager", () => {
  it("shares one authorize between concurrent callers", async () => {
    const s = stub();
    const tokens = await Promise.all(Array.from({ length: 10 }, () => s.tm.getToken()));
    expect(new Set(tokens)).toEqual(new Set(["tok-1"]));
    expect(s.authorizeCount()).toBe(1);
  });

  it("refreshes 60s before expiry", async () => {
    const s = stub({ lifetime: 600 });
    await s.tm.getToken();
    s.advance(539_000); // 61s left
    expect(await s.tm.getToken()).toBe("tok-1");
    s.advance(2_000); // 59s left
    expect(await s.tm.getToken()).toBe("tok-2");
  });

  it("refreshes halfway through very short-lived tokens instead of on every call", async () => {
    const s = stub({ lifetime: 30 });
    await s.tm.getToken();
    s.advance(10_000);
    expect(await s.tm.getToken()).toBe("tok-1");
    s.advance(6_000);
    expect(await s.tm.getToken()).toBe("tok-2");
  });

  it("accepts the token at the top level too (docs show both shapes)", async () => {
    expect(await stub({ shape: "flat" }).tm.getToken()).toBe("tok-1");
  });

  it("sends the bearer token and retries once with a fresh token on 401", async () => {
    const statuses = [401, 200];
    const s = stub({ status: () => statuses.shift() ?? 200 });
    const res = await s.tm.fetchWithAuth("https://example.test/api/v1/groups");
    expect(res.status).toBe(200);
    expect(s.calls.map((c) => c.auth)).toEqual(["Bearer tok-1", "Bearer tok-2"]);
  });

  it("gives up after the retry", async () => {
    const s = stub({ status: () => 401 });
    expect((await s.tm.fetchWithAuth("https://example.test/x")).status).toBe(401);
    expect(s.calls).toHaveLength(2);
  });

  it("doesn't discard a newer token on a late 401", async () => {
    const s = stub();
    await s.tm.getToken();
    s.tm.invalidate("tok-0"); // some older token was rejected
    expect(await s.tm.getToken()).toBe("tok-1");
    expect(s.authorizeCount()).toBe(1);
  });

  it.each([401, 404])("reports bad credentials (%i) without leaking the key", async (status) => {
    const s = stub({ authStatus: status });
    const err = await s.tm.getToken().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect((err as ProviderError).code).toBe("unauthorized");
    expect((err as Error).message).toContain("CHAINLINK_API_KEY");
    expect((err as Error).message).not.toContain("secret-key");
  });
});
