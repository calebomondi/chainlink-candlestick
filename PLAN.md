# Chainlink Candlestick Chart: Implementation Plan

Goal: a web app that shows a live candlestick chart drawn with **TradingView Lightweight Charts**. Data comes from the **Chainlink Data Streams Candlestick API**, and the user can switch between **5m / 15m / 1H / 4H** timeframes.

Decisions made:
- **Chart library:** `lightweight-charts` v5 (latest is 5.3.0, Apache-2.0).
  - The embeddable TradingView widget can't take custom data, so it's not an option.
  - Advanced Charts needs approved access, so it's out for now.
- **Stack:** Next.js 16 (App Router) with TypeScript, Node 24.
- **Credentials:** we don't have them yet, so the first build runs against a **mock provider** that matches the real API's shape.
- **Symbols:** loaded at runtime from `/symbol_info` and filtered by `/groups`.

---

## 1. What the Chainlink API gives us

Source: https://docs.chain.link/data-streams/reference/candlestick-api

| Env | Base URL |
|---|---|
| Testnet | `https://priceapi.testnet-dataengine.chain.link` |
| Mainnet | `https://priceapi.dataengine.chain.link` |

| Endpoint | Use |
|---|---|
| `POST /api/v1/authorize` (form: `login`, `password`) | Returns `{ d: { access_token, expiration }, s }`. The JWT goes in `Authorization: Bearer`. |
| `GET /api/v1/groups` | Groups such as `crypto`, `equities`, `forex`, `equity`. |
| `GET /api/v1/symbol_info?group=` | Parallel arrays: `symbol[]`, `currency[]`, `base-currency[]`. |
| `GET /api/v1/history/rows?symbol&resolution&from&to` | `candles: [[t, o, h, l, c, v], ...]`. Historical data, **updated every minute**. |
| `GET /api/v1/history` | The same data in column format (UDF-style). Not needed for Lightweight Charts. |
| `GET /api/v1/streaming?symbol=A,B` | **HTTP chunked** stream. Price ticks look like `{f:"t", i, fid, p, t, s}` (**about 1/sec**). A heartbeat `{heartbeat}` arrives every 5s. |

Quirks the code has to handle:
1. **Prices are 1e18-scaled floats.** For example, `1.8483674e21` means 1848.3674. Divide by `1e18`.
2. **The sample responses list candles newest-first.** Lightweight Charts *throws* unless data is sorted ascending by time, so we always sort and dedupe.
3. **Volume is always 0 or empty** because the API doesn't support it yet. Don't show a volume pane.
4. **The allowed resolution depends on the window size.** This limits how much history one request can return:

| Timeframe | API `resolution` | Bar (s) | Max window per request | Bars per request (max) | Initial load |
|---|---|---|---|---|---|
| 5m  | `5m`  | 300    | 5 days   | ~1440 | 2 days (~576 bars) |
| 15m | `15m` | 900    | 5 days   | ~480  | 5 days (~480 bars) |
| 1H  | `1h`  | 3600   | 90 days  | ~2160 | 30 days (~720 bars) |
| 4H  | `4h`  | 14400  | 180 days | ~1080 | 90 days (~540 bars) |

   Larger ranges are fetched in **chunks** that stay under the limit. We'll use a safety margin (say 98% of the limit) because the docs don't say whether the bounds are inclusive.
5. **Auth is a JWT that expires.** Cache it on the server, refresh it about 60s before expiry, share one in-flight refresh between concurrent callers, and on a 401 invalidate it and retry once.
6. **The streaming endpoint needs the bearer token.** That means the browser **must not** call Chainlink directly. Everything goes through our server.

## 2. Architecture

```
Browser (Next.js client)                     Next.js server (Node runtime)                 Chainlink
┌──────────────────────────┐   fetch        ┌─────────────────────────────────┐  JWT     ┌──────────────┐
│ SymbolPicker  TF toggle  │──────────────▶ │ /api/groups  /api/symbols       │────────▶ │ /groups      │
│                          │                │ /api/candles  (chunk+normalize) │────────▶ │ /history/rows│
│ CandleChart (LWC v5)     │◀── SSE ─────── │ /api/stream   (SSE fan-out)     │◀─chunked─│ /streaming   │
│  + tick→bar aggregator   │                │   StreamHub singleton           │          └──────────────┘
└──────────────────────────┘                │ TokenManager (cached JWT)       │
                                            │ Provider = chainlink | mock     │
                                            └─────────────────────────────────┘
```

- **Timeframe switching happens on the client.** The live stream is per *symbol*, and the browser builds bars from ticks for the selected timeframe. Changing the timeframe refetches history but **doesn't** reconnect the stream.
- **StreamHub** keeps **one upstream connection** per server process for all symbols any client is watching, then fans ticks out to browser SSE connections. That stops N browser tabs from opening N upstream streams. When the set of symbols changes, it reconnects upstream with the new list (debounced).
- **Provider interface** lets us swap in the mock:
  ```ts
  interface PriceProvider {
    groups(): Promise<string[]>;
    symbols(group?: string): Promise<SymbolInfo[]>;
    history(symbol: string, res: Resolution, from: number, to: number): Promise<Candle[]>; // normalized
    subscribe(symbols: string[], onTick: (t: Tick) => void, onStatus: (s: StreamStatus) => void): () => void;
  }
  ```
  `PRICE_PROVIDER=mock|chainlink` picks the implementation at startup.

## 3. Project layout

```
chainlink-candlestick/
├─ .env.example                 # CHAINLINK_API_BASE, CHAINLINK_USER_ID, CHAINLINK_API_KEY, PRICE_PROVIDER
├─ app/
│  ├─ layout.tsx
│  ├─ page.tsx                  # reads ?symbol=&tf= from URL, renders <ChartShell>
│  └─ api/
│     ├─ groups/route.ts
│     ├─ symbols/route.ts       # ?group=
│     ├─ candles/route.ts       # ?symbol=&tf=&from=&to=
│     └─ stream/route.ts        # ?symbols=  → text/event-stream
├─ components/
│  ├─ ChartShell.tsx            # state: symbol, tf; header + chart
│  ├─ CandleChart.tsx           # 'use client'; owns LWC chart instance
│  ├─ TimeframeToggle.tsx       # 5m | 15m | 1H | 4H
│  ├─ SymbolPicker.tsx          # searchable, grouped
│  ├─ OhlcLegend.tsx            # crosshair OHLC + change %
│  └─ StatusDot.tsx             # live / reconnecting / stale / mock
├─ lib/
│  ├─ timeframes.ts             # TF config table (§1), bucket math
│  ├─ chunking.ts               # split [from,to] into API-legal windows
│  ├─ normalize.ts              # rows → Candle (scale 1e18, sort asc, dedupe)
│  ├─ aggregator.ts             # tick → live bar (client-side)
│  ├─ ndjson.ts                 # incremental parser for chunked stream
│  ├─ format.ts                 # price precision per magnitude
│  └─ providers/
│     ├─ types.ts
│     ├─ index.ts               # picks provider from env
│     ├─ chainlink/{client.ts, token.ts, stream-hub.ts}
│     └─ mock/{index.ts}        # seeded random walk, 1s ticks
├─ hooks/
│  ├─ useCandles.ts             # initial load + lazy-load older history
│  └─ useLiveTicks.ts           # EventSource w/ reconnect
└─ tests/                       # vitest unit + playwright e2e
```

## 4. Server-side details

### 4.1 TokenManager (`lib/providers/chainlink/token.ts`)
- Module-level `{ token, exp, inflight?: Promise }`.
- `getToken()` returns the cached token if `exp - now > 60s`. Otherwise it awaits the shared `inflight` promise, so ten concurrent requests trigger one refresh.
- `authorize` POSTs `application/x-www-form-urlencoded` with `login` and `password`.
- `withAuth(fetchFn)`: on a 401 it invalidates the token and retries once. Anything else is a hard error.
- Credentials are read only from `process.env` and never logged. The `.env*` files go in `.gitignore`.

### 4.2 `/api/candles`
- Validate `symbol` against the cached symbol list. `tf` must be one of `5m|15m|1h|4h`, and `from`/`to` must be integers with `to - from` ≤ 5 × the TF's max window (an abuse cap).
- Default `to = now` and `from = to - initialLoad[tf]`.
- Call `chunking.split(from, to, maxWindow[tf])`, then fetch the chunks **sequentially or with concurrency 2**, since rate limits are unknown.
- Normalize, merge, sort ascending, and dedupe by `time`.
- Return `{ candles: Candle[], hasMore: boolean }`. `hasMore` is false when the oldest chunk comes back empty, which marks the start of the data.
- Caching: use an in-memory LRU keyed by `(symbol, tf, from, to)`. **Closed** bars can stay cached for a long time. Any response that includes the current bar gets a TTL of about 30s, because upstream history refreshes every minute.
- Error mapping: upstream 404 → our 404 `unknown_symbol`; 5xx → 502 with a retry hint; 400 → 400.

### 4.3 `/api/stream` (SSE)
- `export const runtime = 'nodejs'` and `dynamic = 'force-dynamic'`.
- Returns a `ReadableStream` with `Content-Type: text/event-stream`, `Cache-Control: no-cache, no-transform`, and `X-Accel-Buffering: no`.
- Registers with the StreamHub for the requested symbols and unregisters on `request.signal` abort.
- Events:
  - `tick`: `{symbol, price, time}` with the price already scaled.
  - `status`: `live`, `reconnecting` or `stale`.
  - A comment line `:ping` every 15s to keep proxies from closing the connection.
- **StreamHub upstream loop:**
  - `fetch(/streaming?symbol=…)` and read `response.body` through the **ndjson** parser. That parser buffers partial chunks and splits on newlines. It also falls back to splitting on `}{` boundaries if the framing turns out not to be newline-delimited, which we have to verify (see §9).
  - Watchdog: if nothing arrives (tick or heartbeat) for 15s, abort and reconnect.
  - Reconnect with exponential backoff: 1s → 2s → 4s … up to 30s, with jitter.
  - When the upstream reconnects, emit `status: reconnecting` to clients, then `live` once it's back.

### 4.4 `/api/symbols` and `/api/groups`
- Zip the parallel arrays into `{symbol, base, quote, group}[]` and cache for 10 minutes.
- For the grouped picker, call `/symbol_info?group=X` once per group and merge the results.

## 5. Client-side details

### 5.1 Chart setup (`CandleChart.tsx`)
```ts
import { createChart, CandlestickSeries, ColorType } from 'lightweight-charts';
const chart = createChart(el, {
  autoSize: true,
  layout: { background: { type: ColorType.Solid, color: '#0b0e11' }, textColor: '#c7ccd1' },
  timeScale: { timeVisible: true, secondsVisible: false, rightOffset: 6 },
  crosshair: { mode: 1 }, // magnet
});
const series = chart.addSeries(CandlestickSeries, { priceFormat: { type: 'price', precision, minMove } });
```
- Create the chart **once**. Changing the symbol or timeframe calls `series.setData(newCandles)` and `chart.timeScale().fitContent()` / `scrollToRealTime()`, and doesn't remount anything.
- Set `precision` and `minMove` from the price's magnitude: ≥1000 → 2, ≥1 → 4, <1 → 6–8. That keeps forex and small-cap symbols readable.
- Time axis: LWC works in UTC seconds. Use `localization.timeFormatter` and `tickMarkFormatter` to show local time, with an optional UTC toggle.
- Keep TradingView's attribution logo (`layout.attributionLogo`, on by default) to comply with the license.

### 5.2 Timeframe switching
- `TimeframeToggle` updates the `?tf=` URL param. `useCandles` then aborts any in-flight request (`AbortController`), shows a loading overlay, fetches, and calls `setData`.
- **Race guard:** tag each request with `(symbol, tf, requestId)` and ignore stale responses.
- Cache loaded series per `(symbol, tf)` on the client, so going back to a timeframe you already viewed is instant. Merge in fresh tail bars afterwards.

### 5.3 Live bar aggregation (`lib/aggregator.ts`)
- `bucket = floor(tickTime / tfSec) * tfSec`. **Verify that this matches upstream alignment**, especially 4H (see §9). If it doesn't, anchor buckets to the last historical bar's time instead: `last.time + k*tfSec`.
- When a tick arrives:
  - `bucket === current.time`: set `high = max(high, p)`, `low = min(low, p)`, `close = p`, then call `series.update(current)`.
  - `bucket > current.time`: start a new bar with `open = high = low = close = p` and call `series.update(newBar)`. If one or more buckets were skipped, leave the gap.
  - `bucket < current.time`: ignore the tick (it arrived late or out of order).
- **Reconcile against the official candles:** ticks are sampled about once a second, so the highs and lows we build can differ slightly from Chainlink's own candles. About 70s after a bar closes, refetch the last 2 bars from `/api/candles` and `update()` them with the authoritative values.
- **Handoff from history to live:** open the SSE stream *before* the history fetch finishes and buffer ticks. Once history arrives, take its last bar as the current bar (it may be up to 60s stale), then replay the buffered ticks whose `time >= last.time`.

### 5.4 Loading older history as you scroll
- `chart.timeScale().subscribeVisibleLogicalRangeChange(r => { if (r && r.from < 20 && hasMore && !loading) loadOlder(); })`
- `loadOlder` fetches `[oldest.time - maxWindow, oldest.time - 1]`, prepends the bars, and calls `setData(merged)`. LWC keeps the visible range stable when the logical range is restored after the update.

### 5.5 UI
- **Header:** symbol picker (searchable combobox, grouped by `crypto / forex / equities`), the TF toggle `5m 15m 1H 4H`, last price with change % since the visible session open, and a status dot.
- **OHLC legend:** `subscribeCrosshairMove` drives it and shows O/H/L/C and % change for the bar under the cursor. With no hover, it shows the live bar.
- **States:** a loading skeleton, a "No data for this symbol/timeframe" message, an upstream error with a retry button, a "Reconnecting…" banner, and a **MOCK DATA** badge when `PRICE_PROVIDER=mock`.
- **Persistence:** `?symbol=ETHUSD&tf=15m` in the URL, so views can be shared. The last view is also saved in `localStorage`.
- **Tab visibility:** if the tab has been hidden for more than 60s, refetch the tail when it becomes visible again. Browsers throttle hidden tabs, so ticks may have been missed.

## 6. Mock provider
- Seeded random walk (geometric Brownian motion) per symbol, using realistic starting prices: BTC about 95k, ETH about 3.5k, EURUSD about 1.08.
- `symbols()` returns a fixed list of about 8 symbols across 3 groups.
- `history()` generates candles deterministically from `(symbol, bucketTime)`, so they stay the same across reloads, and applies the **same** window-size rules as the real API. That way the chunking logic gets exercised.
- `subscribe()` emits a tick every second that continues from the walk.
- It also returns raw rows in the upstream shape (1e18-scaled, descending), so `normalize.ts` runs on mock data too.

## 7. Testing
**Unit tests (vitest):**
- `chunking`: windows never exceed the limit, the whole span is covered with no gaps, and edge cases at exact boundaries work.
- `normalize`: scaling, descending → ascending order, dedupe, empty arrays.
- `aggregator`: same bucket, new bucket, skipped buckets, late ticks, and 4H alignment.
- `ndjson`: an object split across chunks, several objects in one chunk, heartbeat lines.
- `token`: concurrent refresh happens only once, refresh at 60s before expiry, retry once on 401.

**Route tests:** call the handlers with the mock provider and an upstream stub that returns 401/404/500.

**E2E (Playwright, mock mode):**
- The page loads and the chart canvas renders.
- Switching through all 4 timeframes changes the bar spacing and the URL.
- The live bar's close changes within 3s.
- Scrolling left loads older bars.
- Switching symbols resets the series.

**Manual (once credentials arrive):** check the testnet against the open questions in §9.

## 8. Build phases

| # | Phase | Deliverable | Needs creds? |
|---|---|---|---|
| 0 | **Access** | Create an API key in the self-service portal at app.chain.link → Data Streams (see README "Getting Chainlink credentials"). Feeds are paid subscriptions. | — |
| 1 | **Scaffold** | `create-next-app` (TS, ESLint, no Tailwind unless you want it), vitest, Playwright, `.env.example`, `lightweight-charts@^5.3`. | No |
| 2 | **Core libs + mock** | `timeframes`, `chunking`, `normalize`, `aggregator`, `ndjson`, and the mock provider, all with unit tests. | No |
| 3 | **Chart + TF switching** | API routes on the mock provider, `CandleChart`, `TimeframeToggle`, `SymbolPicker`, and history loading. Static candles render for all 4 timeframes. | No |
| 4 | **Live updates** | SSE route, StreamHub (mock), `useLiveTicks`, live bar aggregation, status dot. | No |
| 5 | **Polish** | Lazy history loading, OHLC legend, URL state, empty/error states, reconciliation refetch, E2E tests. | No |
| 6 | **Chainlink provider** | TokenManager, real client, real StreamHub upstream. Run the §9 checks against the testnet and adjust the aggregator, parser and scaling. | **Yes** |
| 7 | **Deploy** | Use a long-running Node host (**Railway**, Fly, or a VPS), **not** Vercel serverless, because SSE plus a shared upstream stream need a persistent process and Vercel's function time limits would cut streams. Set env vars and add a health check. | Yes |

Phases 1–5 can be finished entirely on the mock provider, and once credentials arrive, phase 6 is a contained swap.

## 9. Open questions to check against the real API
1. **Stream framing:** is `/streaming` newline-delimited JSON? Can one chunk contain several objects, or a partial one?
2. **Bar time semantics:** is `t` in history the bar's *open* time? (Assumed yes.)
3. **Bucket alignment:** do 4H bars start at 00/04/08… UTC? Do 15m bars start at :00/:15…?
4. **Scaling:** are forex and equity symbols also 1e18-scaled, or is the scale per feed?
5. **Window bounds:** is the "5 days" limit for 5m/15m inclusive? Probe 5d exactly against 5d+1s.
6. **Ordering:** does history always come back newest-first?
7. **Token lifetime and rate limits:** how long until `expiration`, and what are the request limits?
8. **Market hours:** equities and forex feeds have gaps on weekends and outside market hours. Confirm that the API leaves those buckets out rather than returning flat candles. (LWC handles either, but the aggregator shouldn't invent bars during closed hours.)
9. **Live ticks vs. candles:** does the stream price match what the candle close is built from (mid vs. benchmark price)?

### Answers (mainnet, `npm run check:chainlink`, 2026-11-26)

Portal credentials are **mainnet** credentials. Testnet `/authorize` returns 404 `user not found` for them.

| # | Answer | Effect on the code |
|---|---|---|
| 1 | Newline-delimited JSON. Every chunk ended in `\n`; 11 of 26 chunks held several objects; none were partial. | `NdjsonParser` already handles this. |
| 2 | `t` is the bar's open time (bars sit exactly on the grid). | As assumed. |
| 3 | Aligned to the Unix epoch grid for all four timeframes. 4H bars open at 00/04/08/12/16/20 UTC. | `floor(t / tfSec) * tfSec` is correct. No anchoring needed. |
| 4 | All groups use 1e18 (ETHUSD 1689.85, EURUSD 1.097285, ORCLUSD 103.95). | One `PRICE_SCALE` is correct. |
| 5 | `limit` and `limit + 1s` both return 200; `limit × 1.1` returns 400 `Invalid resolution`. | The 98% chunking margin is safe. |
| 6 | Always newest-first. | `normalize` sorts ascending; as assumed. |
| 7 | JWT lasts 24h (86401s). 15 parallel requests all returned 200; no rate-limit headers. | 60s-early refresh is fine. Concurrency 2 is conservative. |
| 8 | **Closed hours are returned as flat bars (o=h=l=c), not left out.** EURUSD: 48 flat 1h bars in 7 days, all at the weekend. ORCLUSD: 111 flat bars in 7 days (weekend, overnight and the 26 Nov US holiday). The stream also keeps ticking the unchanged price while the market is closed. | Live bars match history, because flat ticks build flat bars. Equity charts show long flat stretches. Hiding them is a UI choice, not a correctness fix. |
| 9 | Tick vs latest 5m close: ETHUSD −0.15%, EURUSD −0.014%, ORCLUSD 0%. The bar compared is the newest, still-updating one, so the gap is mostly price movement within the bar. | Not conclusive. The ~70s reconciliation refetch already overwrites built bars with official values. |

Stream: about 1.65 ticks/s across 3 symbols, heartbeat about every 4.7s (watchdog is 15s).

## 10. Risks and mitigations
| Risk | Mitigation |
|---|---|
| Credentials delayed | The mock provider covers everything except phase 6. |
| Upstream rate limits | Server-side LRU cache, a single shared upstream stream, sequential chunk fetches. |
| Built highs/lows differ from official candles | Refetch to reconcile after each bar closes. |
| Hosting kills long connections | Deploy on a persistent Node host; send SSE pings every 15s; the client reconnects automatically (EventSource already does, plus our own backoff). |
| Precision loss from 1e21 floats | float64 keeps about 15 significant digits, which is far beyond display precision. Only a concern if we later verify reports onchain, and that's out of scope. |
| Out-of-order data crashes LWC | Always sort and dedupe in `normalize`; the aggregator drops ticks older than the current bar. |

## 11. Out of scope (for now)
- Volume (not provided upstream), indicators, and drawing tools. Adding these later would mean moving to TradingView Advanced Charts, and the provider layer could be reused for that.
- Onchain verification of Data Streams reports.
- Accounts, multi-chart layouts, alerts.
