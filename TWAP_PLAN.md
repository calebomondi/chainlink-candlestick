# TWAP Overlay: Implementation Plan

Goal: draw a **time-weighted average price (TWAP)** line on top of the candlesticks. It
updates live and can be switched between a **session TWAP** (the default) and a **rolling
TWAP**. Volume is always 0 in the Chainlink Candlestick API (PLAN.md §1), so VWAP isn't
possible and TWAP is the volume-free benchmark to use instead.

Status: **built** (steps 1–6). Builds on phases 1–6 of [PLAN.md](./PLAN.md).

> **Superseded display:** the TWAP is now drawn as candles in its own pane, not a line on the
> price chart. See [TWAP_CANDLES_PLAN.md](./TWAP_CANDLES_PLAN.md). The definitions, modes and
> rules below still apply; each candle's close is the line value described here.

---

## 1. Definitions

**TWAP** = Σ(priceᵢ · Δtᵢ) / ΣΔtᵢ. Every bar on one timeframe covers the same Δt, so
over bars this is the plain mean of one representative price per bar.

| Term | Definition |
|---|---|
| Bar price | **Typical price** `(high + low + close) / 3`. It stands in for the whole bar better than the close alone. |
| Closed bar | A bar with `open === high === low === close`. The real API returns these for closed market hours (PLAN.md §9.8). |
| Session TWAP | The running mean of bar prices since the session anchor. It resets at each anchor. |
| Rolling TWAP(N) | The mean of the last N counted bar prices. |
| Counted bar | A bar that goes into the TWAP: every bar for crypto, and every bar except closed bars for forex and equities. |

### 1.1 Session anchors

| Timeframe | Anchor | Why |
|---|---|---|
| 5m / 15m / 1H | 00:00 UTC each day | Matches `lib/session.ts` and the "today" change in the toolbar. |
| 4H | Monday 00:00 UTC each week | A day has only 6 bars, which would make the line jumpy. |

The anchor for time `t` is `floor(t / P) * P`, where P is 1 day. The 4H weekly anchor is
`floor((t - MONDAY_OFFSET) / WEEK) * WEEK + MONDAY_OFFSET`, with
`MONDAY_OFFSET = 4 * DAY` (1 Jan 1970 was a Thursday).

### 1.2 Edge rules

1. **Partial first session.** If the oldest loaded bar is later than its session's anchor,
   that session's average is missing its start. **Don't draw points for that session.**
   Loading older history recomputes everything (§3.3), so the points appear once the start
   of the session is loaded.
2. **Closed bars for forex and equities** are skipped. They produce no point, and the line
   joins across the gap. The **session anchor is still calendar-based**, so an equity
   session TWAP resets at 00:00 UTC and starts accumulating at that day's first counted bar.
3. **Rolling warm-up.** Points start at the Nth counted bar.
4. **Empty sessions.** A session with no counted bars, such as a weekend for equities,
   produces no points.
5. **The forming bar** counts with its current live values. Its TWAP point moves while the
   bar forms, then settles when the next bar starts. The official refetch about 70s after
   close (PLAN.md §5.3) replaces the bar, and the TWAP is recomputed from it.

---

## 2. User-facing behaviour

- **TWAP control** in the toolbar, after the timeframe toggle. It's a segmented control
  styled like `TimeframeToggle`:
  `Off | Session | 20 | 50`
  - The default is **Session**.
  - `20` and `50` are rolling periods in bars.
- **Line style:** amber `#f0b90b` (it shows up against the teal and red candles), 2px wide
  and solid. The axis label shows the last value, titled `TWAP` (or `TWAP 20`). No
  horizontal price line and no crosshair marker.
- **Legend** (`OhlcLegend`) gets a section after the OHLC values:
  `TWAP 1,688.42  −0.12%`, the signed distance of the close from TWAP. This is for the
  hovered bar, or the current bar when nothing is hovered. It's hidden when TWAP is off or
  the bar has no TWAP point.
- **Persistence:**
  - URL: `?symbol=ETHUSD&tf=15m&twap=session`, with values `off|session|20|50`.
  - The `lastView` cookie stores it too.
  - A missing or invalid value means Session.

---

## 3. Design

### 3.1 New module: `lib/twap.ts` (pure, no React)

```ts
export type TwapMode = "off" | "session" | 20 | 50;          // serialized as off|session|20|50
export const TWAP_MODES: readonly TwapMode[];
export function parseTwapMode(v: unknown): TwapMode | null;
export function serializeTwapMode(m: TwapMode): string;

export interface TwapConfig {
  mode: Exclude<TwapMode, "off">;
  tf: Timeframe;
  skipClosedBars: boolean;      // group !== "crypto"
}
export interface TwapPoint { time: number; value: number }

export function typicalPrice(c: Candle): number;
export function isClosedBar(c: Candle): boolean;
export function sessionAnchor(time: number, tf: Timeframe): number;

/** All points for ascending, deduped candles. Applies every rule in §1.2. */
export function computeTwap(candles: Candle[], cfg: TwapConfig): TwapPoint[];

/**
 * Incremental form for live updates. Built from history; then `update(bar)` for the
 * forming bar returns its point (or null). Mirrors LiveBarAggregator's contract:
 * same time → recompute the forming point; newer time → commit the previous
 * forming bar, start a new one; older time → ignored (null).
 */
export class TwapTracker {
  constructor(cfg: TwapConfig, history: Candle[]);
  update(bar: Candle): TwapPoint | null;
}
```

Internal state:
- **Session:** `{ anchor, sum, count }` for committed bars, plus the forming bar. A forming
  bar whose anchor differs from the committed anchor resets the sum.
- **Rolling:** a ring buffer of the last N−1 committed bar prices and their running sum.
- **Partial first session:** a `firstAnchorIncomplete` flag stops points until the
  anchor changes.

`computeTwap` is written as `new TwapTracker(cfg, [])` fed each bar in turn. That makes
history and live updates **use the same code**, so they can't disagree. One test asserts
this directly (§5).

Complexity: O(n) for history (at most a few thousand bars), O(1) per tick.

### 3.2 New hook: `hooks/useTwap.ts`

```ts
function useTwap(
  candles: Candle[],              // shownCandles from ChartShell
  liveBar: Candle | null,         // from useLiveBar
  cfg: TwapConfig | null,         // null when mode === "off"
  seriesKey: string,
): { points: TwapPoint[]; live: TwapPoint | null; at(time: number): number | undefined };
```

- `points` uses `useMemo` on `computeTwap(candles, cfg)`. It recomputes on new history,
  on prepended older bars, on reconciliation refetches, and on changes to symbol,
  timeframe or mode.
- It keeps a `TwapTracker` in a ref that's rebuilt whenever `points` is recomputed. On
  each `liveBar` change it calls `tracker.update(liveBar)` and returns the result as `live`.
- `at(time)` looks up the TWAP for a time, for the legend: a `Map` from `points` plus `live`.

**Why a hook and props, not the chart's imperative `update()` path:** `useLiveBar` already
calls `setLive` on every tick, so `ChartShell` re-renders on every tick anyway. A
declarative `live` prop adds no renders and keeps TWAP state out of `CandleChart`.

### 3.3 `components/CandleChart.tsx` changes

- New optional prop `twap?: { points: TwapPoint[]; live: TwapPoint | null; title: string } | null`.
- In the create-once effect: `const twapSeries = chart.addSeries(LineSeries, { color, lineWidth: 2,
  priceLineVisible: false, crosshairMarkerVisible: false, lastValueVisible: true })`.
  Keep it in a ref and clear it in the cleanup.
- **The order of effects matters.** Live candles are applied imperatively (`series.update`),
  but TWAP data goes through props. A separate effect calls `twapSeries.setData(points)`,
  `applyOptions({ title, visible: twap != null })` and the price format, so its precision
  matches the candles.
- A second effect, keyed on `twap.live`, calls `twapSeries.update(live)` only when
  `live.time >= lastTwapTime`. LWC throws on older times, the same guard as the candle path.
- Crosshair: `param.seriesData.get(twapSeries)` gives the hovered TWAP. Change `onHover` to
  `(bar: Candle | null, twap: number | null)`.
- Add `data-twap-points={points.length}` to the container for e2e tests, like `data-bars`.

### 3.4 `components/TwapToggle.tsx` (new)

A copy of `TimeframeToggle`'s radiogroup pattern with values from `TWAP_MODES` and
labels `Off`, `Session`, `20`, `50`. It has `aria-label="TWAP"`, and a `title` on each
button explains it, for example "Session TWAP: average typical price since 00:00 UTC
(weekly for 4H)".

### 3.5 `components/ChartShell.tsx` changes

- Add `twapMode` state, initialised from a new prop `initialTwap`.
- `persistView(symbol, tf, twap)` writes `twap` to the URL and cookie.
- Look up the selected symbol's group in `symbols` to get `skipClosedBars`.
- Call `useTwap(shownCandles, currentBar, cfg, key)`. Use `currentBar` rather than
  `live.liveBar`, because it already handles live versus last-historical bar.
- Hover state becomes `{ bar, twap }`. Pass the TWAP value to the legend: the hovered
  value, or `twap.live?.value ?? last point` when not hovering.

### 3.6 `components/OhlcLegend.tsx` changes

- New optional props `twap?: number` and `twapLabel?: string`.
- Render `<span className="twap">TWAP <b>…</b> <i class="up|down">±x.xx%</i></span>`
  using the existing `formatPrice` and `formatChange(twap, close)`.

### 3.7 `lib/last-view.ts` and `app/page.tsx` changes

- Cookie format: `symbol|tf|twap`. `parseLastView` accepts the old 2-field form and treats
  the missing mode as Session, so existing cookies keep working.
- `page.tsx` reads `params.twap` (URL first, then cookie, then the default) and passes
  `initialTwap`.

### 3.8 Mock provider: match the real API's closed-market behaviour

The real API returns **flat bars** for closed hours (PLAN.md §9.8). The mock leaves those
bars out (`lib/providers/mock/index.ts:97`, `:134`, `:232`). To exercise the TWAP's
closed-bar skipping without credentials, change the mock as follows:
- During closed hours, **history** gives flat bars at the last traded price.
- During closed hours, the **stream** keeps ticking the unchanged price, as the real one does.
- Update the comment that cites §9.8, plus any mock-provider unit tests or e2e bar counts
  that assumed missing bars.

This is a separate commit, so it can be reverted independently if it causes trouble.

### 3.9 Styling (`app/globals.css`)

- `.twap-toggle` reuses the `.tf-toggle` rules, sharing a selector rather than duplicating them.
- `.ohlc .twap` uses the amber colour for the label, and the value uses the existing
  `.up` / `.down` classes.
- The toolbar already wraps on narrow screens. Check that it still fits at 375px.

---

## 4. Build order (commits)

| # | Step | Files | Done when |
|---|---|---|---|
| 1 | TWAP maths and unit tests | `lib/twap.ts`, `tests/unit/twap.test.ts` | All §5 unit cases pass |
| 2 | Mock closed-hour flat bars | `lib/providers/mock/index.ts`, mock tests | `npm test` is green and the e2e bar-count tests still pass |
| 3 | Chart line and hook | `hooks/useTwap.ts`, `CandleChart.tsx`, `ChartShell.tsx` | The line draws and follows live ticks in `npm run dev` (mock) |
| 4 | Toggle, legend, persistence | `TwapToggle.tsx`, `OhlcLegend.tsx`, `last-view.ts`, `page.tsx`, `globals.css` | URL and cookie round-trip; the legend shows TWAP and the distance |
| 5 | E2E tests | `tests/e2e/twap.spec.ts` | Passes on both the mock and the fake-Chainlink projects |
| 6 | Docs | `README.md` features, this file's status | — |
| 7 | Verify and ship | — | `lint`, `typecheck`, `test` and `test:e2e` are green. Merge to `main`, which triggers a Railway auto-deploy. Smoke-test the live URL |

---

## 5. Tests

**Unit (`tests/unit/twap.test.ts`):**
- `typicalPrice` and `isClosedBar` basics.
- `sessionAnchor`: 00:00 UTC for intraday timeframes, and Monday 00:00 UTC for 4H, including a
  Sunday 23:59 bar going into the previous week.
- Session: the mean resets exactly at the anchor. The first bar after the anchor equals its own typical price.
- Partial first session: no points until the next anchor. When history starts exactly on
  the anchor, points appear right away.
- Closed bars: skipped when `skipClosedBars`, counted for crypto, and an all-closed session gives no points.
- Rolling(N): the first point is at the Nth counted bar and matches a hand-computed mean.
  Closed bars don't fill the window.
- Tracker:
  - A same-time update replaces the forming value.
  - A newer bar commits the previous one.
  - An older bar returns null.
  - A forming bar crossing an anchor resets the sum.
- **History and live agree:** for random candle series (seeded), feeding bars to a
  `TwapTracker` one at a time (with intermediate updates to each forming bar) ends with the
  same points as `computeTwap`.
- `parseTwapMode` / `serializeTwapMode` round-trip, and invalid input gives null.
- `last-view`: 3-field round-trip, and the old 2-field cookie still parses.

**E2E (`tests/e2e/twap.spec.ts`, mock and fake-Chainlink projects):**
- The default view has `data-twap-points > 0`, and the legend shows `TWAP`.
- Clicking **Off** gives zero points, hides the legend's TWAP section and sets `?twap=off`.
  Reloading keeps it off.
- Clicking **20** sets `?twap=20` and the point count changes.
- The live TWAP value in the legend changes within about 5s, for a crypto symbol on 5m.
- Equities on 1H (mock with step 2): the number of TWAP points is less than the number of
  bars, because closed bars are skipped.

---

## 6. Risks

| Risk | Mitigation |
|---|---|
| TWAP misread as an official Chainlink value | Label it "TWAP" in the UI and explain in the button's `title` that it's computed from the chart's candles. |
| Live and history drift apart | One code path (§3.1) and the "history and live agree" test. |
| LWC throws when updating an older time on the line series | Same `time >= last` guard as the candle path (§3.3). |
| Recomputing on every tick | `computeTwap` only reruns when `candles` changes; ticks go through the O(1) tracker. |
| The mock change in step 2 breaks existing tests | Separate commit, so the tests can be adjusted or the change reverted. |
| Partial first session hides the line on short loads | 5m loads 2 days, so at least one full session is shown. Hiding is better than a misleading half-day average. |

## 7. Out of scope

- An exact tick-by-tick TWAP for the forming bar (the typical price is close enough at about 1 tick/s).
- User-defined rolling periods or custom anchors.
- Server-side TWAP or a TWAP API endpoint.
- TWAP bands (standard deviation) or alerts.
