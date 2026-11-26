/**
 * Probe the real Candlestick API for the open questions in PLAN.md §9.
 *
 *   npm run check:chainlink            # uses CHAINLINK_* from .env.local / the environment
 *
 * Read-only: it authorizes, reads groups/symbols/history and listens to the stream
 * for ~20s. It prints findings; it never prints credentials or tokens.
 */
import { NdjsonParser } from "@/lib/ndjson";
import { normalizeRows, normalizeStreamMessage, PRICE_SCALE } from "@/lib/normalize";
import { chainlinkConfigFromEnv, ChainlinkProvider } from "@/lib/providers/chainlink/client";
import { TF_CONFIG, TIMEFRAMES, type Timeframe } from "@/lib/timeframes";

const STREAM_SECONDS = Number(process.env.CHECK_STREAM_SECONDS ?? 20);
const config = chainlinkConfigFromEnv();
const provider = new ChainlinkProvider(config);
const tokens = provider.tokens;
const now = () => Math.floor(Date.now() / 1000);

function section(title: string) {
  console.log(`\n── ${title} ${"─".repeat(Math.max(0, 60 - title.length))}`);
}
function finding(label: string, value: unknown) {
  console.log(`  ${label.padEnd(34)} ${typeof value === "string" ? value : JSON.stringify(value)}`);
}

async function rawGet(path: string, params: Record<string, string | number>) {
  const qs = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)]));
  const res = await tokens.fetchWithAuth(`${config.baseUrl}${path}?${qs}`, { signal: AbortSignal.timeout(20_000) });
  const text = await res.text();
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch {
    // keep null
  }
  return { status: res.status, headers: res.headers, body, text };
}

async function rows(symbol: string, tf: Timeframe, from: number, to: number) {
  const r = await rawGet("/api/v1/history/rows", { symbol, resolution: TF_CONFIG[tf].resolution, from, to });
  const raw = ((r.body as { candles?: unknown[][] } | null)?.candles ?? []) as number[][];
  return { ...r, raw };
}

async function main() {
  console.log(`Chainlink Candlestick API check against ${config.baseUrl}`);

  // §9.7 token lifetime
  section("Auth (§9.7)");
  const authStart = Date.now();
  const authRes = await fetch(`${config.baseUrl}/api/v1/authorize`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ login: config.userId, password: config.apiKey }),
  });
  const authBody = (await authRes.json().catch(() => null)) as Record<string, unknown> | null;
  finding("authorize status", authRes.status);
  if (!authRes.ok) {
    // errmsg echoes the user id at most, never the API key.
    if (typeof authBody?.errmsg === "string") finding("upstream error", authBody.errmsg);
    const hint: Record<number, string> = {
      400: "CHAINLINK_USER_ID is malformed. It must be the Data Streams Username (a UUID).",
      401: "The user exists but the key was rejected. Check CHAINLINK_API_KEY is the Candlestick API key, not the HMAC Secret.",
      404: `This user doesn't exist on ${config.baseUrl}. Testnet and mainnet credentials are separate. Try the other CHAINLINK_API_BASE.`,
    };
    console.log(`\nAuthorization failed. ${hint[authRes.status] ?? "Check CHAINLINK_USER_ID (Data Streams Username) and CHAINLINK_API_KEY (Candlestick API key)."}`);
    process.exit(1);
  }
  const data = (authBody?.d ?? authBody) as Record<string, unknown>;
  finding("response shape", authBody?.d ? "token under d" : "token at top level");
  const exp = Number(data?.expiration);
  finding("token lifetime", Number.isFinite(exp) ? `${Math.round(exp - authStart / 1000)}s (expiration ${exp})` : "no expiration field");

  // Catalog
  section("Groups and symbols");
  const groups = await provider.groups();
  finding("groups", groups);
  const byGroup: Record<string, string[]> = {};
  for (const g of groups) byGroup[g] = (await provider.symbols(g)).map((s) => s.symbol);
  for (const [g, syms] of Object.entries(byGroup)) finding(`${g} (${syms.length})`, syms.slice(0, 8).join(", ") + (syms.length > 8 ? ", …" : ""));
  const pick = (g: string, prefer: string[]) => prefer.find((s) => byGroup[g]?.includes(s)) ?? byGroup[g]?.[0];
  const crypto = pick("crypto", ["ETHUSD", "BTCUSD"]);
  const samples = [
    crypto && { group: "crypto", symbol: crypto },
    pick("forex", ["EURUSD"]) && { group: "forex", symbol: pick("forex", ["EURUSD"])! },
    (pick("equities", ["AAPL"]) ?? pick("equity", ["AAPL"])) && { group: "equities", symbol: (pick("equities", ["AAPL"]) ?? pick("equity", ["AAPL"]))! },
  ].filter(Boolean) as { group: string; symbol: string }[];
  finding("sample symbols", samples.map((s) => s.symbol));
  if (!crypto) {
    console.log("\nNo crypto symbol available; stopping.");
    return;
  }

  // §9.2, §9.3, §9.6 ordering and alignment; §9.4 scaling
  section("History: ordering, alignment, scaling (§9.2–9.4, §9.6)");
  for (const tf of TIMEFRAMES) {
    const sec = TF_CONFIG[tf].seconds;
    const r = await rows(crypto, tf, now() - Math.min(TF_CONFIG[tf].initialLoad, 3 * 86400), now());
    if (r.status !== 200) {
      finding(`${tf}`, `HTTP ${r.status} ${r.text.slice(0, 120)}`);
      continue;
    }
    const times = r.raw.map((x) => Number(x[0]));
    const order = times.length < 2 ? "n/a" : times[0] > times[1] ? "newest first" : "oldest first";
    const offsets = [...new Set(times.map((t) => ((t % sec) + sec) % sec))];
    finding(`${tf} bars / order`, `${times.length} / ${order}`);
    finding(`${tf} offset from epoch grid`, offsets.length === 1 && offsets[0] === 0 ? "aligned (0s)" : `offsets ${JSON.stringify(offsets.slice(0, 5))}s`);
    if (tf === "4h" && times.length) finding("4h bar UTC hours", [...new Set(times.map((t) => new Date(t * 1000).getUTCHours()))].sort((a, b) => a - b));
    const steps = times.slice(1).map((t, i) => Math.abs(t - times[i]));
    const gaps = steps.filter((d) => d > sec).length;
    finding(`${tf} gaps > 1 bar`, gaps);
  }
  for (const { group, symbol } of samples) {
    const r = await rows(symbol, "1h", now() - 3 * 86400, now());
    const last = r.raw.find(() => true);
    finding(`${group} ${symbol} raw close`, last ? `${last[4]} → ÷1e18 = ${Number(last[4]) / PRICE_SCALE}` : `no rows (HTTP ${r.status})`);
  }

  // §9.5 window bounds
  section("Window bounds (§9.5)");
  for (const tf of TIMEFRAMES) {
    const max = TF_CONFIG[tf].maxWindow;
    const to = now();
    const exact = await rows(crypto, tf, to - max, to);
    const over = await rows(crypto, tf, to - max - 1, to);
    const way = await rows(crypto, tf, to - Math.round(max * 1.1), to);
    finding(`${tf} span = limit`, `HTTP ${exact.status}`);
    finding(`${tf} span = limit + 1s`, `HTTP ${over.status}${over.status !== 200 ? ` ${over.text.slice(0, 80)}` : ""}`);
    finding(`${tf} span = limit × 1.1`, `HTTP ${way.status}${way.status !== 200 ? ` ${way.text.slice(0, 80)}` : ""}`);
  }

  // §9.8 market hours
  section("Market hours (§9.8)");
  for (const { symbol } of samples.filter((s) => s.group !== "crypto")) {
    const r = await rows(symbol, "1h", now() - 7 * 86400, now());
    const bars = normalizeRows(r.raw);
    const flat = bars.filter((b) => b.open === b.high && b.high === b.low && b.low === b.close).length;
    const weekend = bars.filter((b) => [0, 6].includes(new Date(b.time * 1000).getUTCDay())).length;
    finding(`${symbol} 1h bars over 7d`, bars.length);
    finding(`${symbol} flat bars (o=h=l=c)`, flat);
    finding(`${symbol} weekend bars`, weekend);
  }

  // §9.1 framing, §9.9 tick vs candle
  section(`Stream framing (§9.1) — listening ${STREAM_SECONDS}s`);
  const streamSymbols = samples.map((s) => s.symbol);
  const abort = new AbortController();
  const res = await tokens.fetchWithAuth(`${config.baseUrl}/api/v1/streaming?symbol=${streamSymbols.join(",")}`, { signal: abort.signal });
  finding("stream status / content-type", `${res.status} / ${res.headers.get("content-type")}`);
  const stats = { chunks: 0, chunksEndingInNewline: 0, chunksWithPartial: 0, multiObjectChunks: 0, ticks: 0, heartbeats: 0, other: 0 };
  const lastTick: Record<string, { price: number; time: number }> = {};
  const heartbeatTimes: number[] = [];
  const sampleRaw: string[] = [];
  if (res.ok && res.body) {
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    const parser = new NdjsonParser();
    const stopAt = Date.now() + STREAM_SECONDS * 1000;
    setTimeout(() => abort.abort(), STREAM_SECONDS * 1000 + 500);
    try {
      while (Date.now() < stopAt) {
        const { value, done } = await reader.read();
        if (done) break;
        const text = decoder.decode(value, { stream: true });
        if (sampleRaw.length < 3) sampleRaw.push(text.slice(0, 200));
        stats.chunks++;
        if (text.endsWith("\n")) stats.chunksEndingInNewline++;
        const objs = parser.push(text);
        if (objs.length > 1) stats.multiObjectChunks++;
        if (!/}\s*$/.test(text)) stats.chunksWithPartial++;
        for (const o of objs) {
          const m = normalizeStreamMessage(o);
          if (m?.type === "tick") {
            stats.ticks++;
            lastTick[m.tick.symbol] = { price: m.tick.price, time: m.tick.time };
          } else if (m?.type === "heartbeat") {
            stats.heartbeats++;
            heartbeatTimes.push(Date.now());
          } else stats.other++;
        }
      }
    } catch {
      // aborted
    }
    abort.abort();
  }
  finding("chunk stats", stats);
  finding("newline-delimited?", stats.chunks && stats.chunksEndingInNewline === stats.chunks ? "yes (every chunk ends in \\n)" : "no / mixed (parser handles both)");
  finding("raw sample", sampleRaw.map((s) => s.replace(/\n/g, "\\n")));
  const hbGaps = heartbeatTimes.slice(1).map((t, i) => t - heartbeatTimes[i]);
  if (hbGaps.length) finding("heartbeat interval (ms)", Math.round(hbGaps.reduce((a, b) => a + b, 0) / hbGaps.length));
  finding("ticks per second", (stats.ticks / STREAM_SECONDS).toFixed(2));

  section("Tick vs candle close (§9.9)");
  for (const [symbol, t] of Object.entries(lastTick)) {
    const r = await rows(symbol, "5m", now() - 3600, now());
    const bars = normalizeRows(r.raw);
    const last = bars.at(-1);
    if (!last) continue;
    const diff = ((t.price - last.close) / last.close) * 100;
    finding(`${symbol} tick vs last 5m close`, `${t.price} vs ${last.close} (${diff.toFixed(4)}%, bar ${new Date(last.time * 1000).toISOString()})`);
  }

  // §9.7 rate limits
  section("Rate limits (§9.7)");
  const burst = await Promise.all(Array.from({ length: 15 }, () => rows(crypto, "1h", now() - 86400, now())));
  const codes = burst.reduce<Record<number, number>>((acc, r) => ((acc[r.status] = (acc[r.status] ?? 0) + 1), acc), {});
  finding("15 parallel requests → status counts", codes);
  const rlHeaders = [...burst[0].headers.entries()].filter(([k]) => /rate|limit|retry/i.test(k));
  finding("rate-limit headers", rlHeaders.length ? Object.fromEntries(rlHeaders) : "none");

  console.log("\nDone. Paste this output back so the aggregator, parser and limits can be adjusted (PLAN.md §8, phase 6).");
}

main().catch((err) => {
  console.error(`\nCheck failed: ${(err as Error).message}`);
  process.exit(1);
});
