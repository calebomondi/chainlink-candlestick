# TWAP Candles: Implementation Plan

Goal: draw the TWAP as **candlesticks in their own pane below the price chart**, replacing
the continuous amber line. Each candle shows **how the TWAP itself moved during that bar**.

Status: **built** (steps 1–5). Builds on the TWAP overlay ([TWAP_PLAN.md](./TWAP_PLAN.md)). Modes
(Off / Session / 20 / 50), session anchors, closed-bar skipping, partial-session rules and
persistence all stay the same. Only the **shape of each point** and **where it's drawn** change.

Decisions (agreed 2026-12-01):
- **Placement:** a separate pane under the price candles, sharing the time axis.
- **Meaning:** a TWAP candle shows the TWAP's own movement during the bar, not price minus TWAP.

---

## 1. What a TWAP candle is

The definitions come from the TWAP state just **before** bar *i* is added.

| Mode | State before bar *i* | f(x): the TWAP if bar *i*'s price were x |
|---|---|---|
| Session | S = sum, n = count of counted bars so far this session | f(x) = (S + x) / (n + 1) |
| Rolling N | W = sum of the last N−1 counted bar prices | f(x) = (W + x) / N |

TWAP candle for bar *i*. Its bar price is the typical price tp = (H + L + C) / 3:

| Field | Value | Meaning |
|---|---|---|
| **close** | f(tp) | The TWAP after this bar. **Identical to today's line value.** |
| **open** | The previous TWAP candle's close if there is one (same session in Session mode; any earlier point in Rolling mode), otherwise f(bar.open) | Where the TWAP stood when the bar started |
| **high** | max(open, close, f(bar.high)) | The highest the TWAP could have reached during this bar |
| **low** | min(open, close, f(bar.low)) | The lowest the TWAP could have reached during this bar |

- **Up (green)** means the TWAP rose during the bar, which happens when the bar traded above
  the running average. **Down (red)** means it fell.
- `max`/`min` keep every candle valid. Lightweight Charts needs high ≥ max(open, close) and
  low ≤ min(open, close). A price gap can put `open` outside [f(low), f(high)].
- **Wick meaning:** f(high) and f(low) are the TWAP values if the whole bar had traded at its
  high or low. They mark the range the TWAP could have reached, not a recorded path.
  They're computed from OHLC alone, so history and live use the same formula.

### 1.1 Rules carried over unchanged (TWAP_PLAN.md §1.2)
- Closed bars (forex/equities) and partial first sessions produce **no candle**. The pane
  shows a gap there. The previous-close link for `open` skips over them.
- The first candle of each session opens at f(bar.open) = bar.open, because n = 0. That
  makes the reset visible as a jump.
- Rolling: the first candle appears at the Nth counted bar and opens at f(bar.open).
- The forming candle is recomputed on every tick from the live bar's OHLC. When the next
  bar starts, it's final.

### 1.2 What it will look like (worth knowing before building)
- **Session mode gets flatter as the day goes on.** Each new bar moves the average by only
  about 1/n, so late-session candles shrink towards dashes. Early-session candles are big.
  That's accurate (the average is settling), but it's the opposite of how price candles look.
- **Rolling 20/50 gives steadier candle sizes**, because each bar always has 1/N weight.
- Consider making **20 the default** when candles ship. This is listed as an open question
  (§7) and is not decided.

---

## 2. Rendering

### 2.1 Pane
- TWAP candles live in **pane 1**:
  `chart.addSeries(CandlestickSeries, options, 1)`.
- **Off removes it:** `chart.removeSeries(twapSeries)`. Lightweight Charts v5 removes empty
  panes by default (`preserveEmptyPane` is false), so the price pane takes the full height
  again. **On** adds the series back.
- Sizing: `chart.panes()[0].setStretchFactor(3)`, `[1].setStretchFactor(1)`, so the TWAP
  pane gets about 25% of the height. At 375×740 that leaves about 120px, which is still readable.
- Both panes share the time axis, so scrolling, zooming and loading older history move them
  together.

### 2.2 Style
TWAP candles must not be mistaken for price candles:
- **Colours:** up `#f0b90b` (amber, the current TWAP colour) and down `#8a6d1f` (dark amber),
  filled bodies with matching wicks.
- **Axis label:** the series `title` shows `TWAP` or `TWAP 20` on the pane's price axis,
  with the last-value label on.
- **Price format:** the same precision as the price candles, set where the main series format is set.

### 2.3 Legend
The main `OhlcLegend` keeps its TWAP section and extends it for the hovered or current bar:
`TWAP O 1,701.20 H 1,701.90 L 1,700.85 C 1,701.48  close vs TWAP −2.62%`
- "close vs TWAP" is still **price close vs TWAP close**. That's the number most useful for trading.
- No separate DOM legend in the TWAP pane. Positioning it would mean tracking pane heights
  for little benefit. Listed in §7 if wanted later.

---

## 3. Code changes

### 3.1 `lib/twap.ts`
- Add `export interface TwapCandle { time; open; high; low; close }`. `close` is today's `value`.
- `TwapTracker`:
  - Track `prevClose: number | null` and, for Session mode, the anchor it belongs to.
    Setting `prevClose` happens when a counted bar is **committed**; a session reset clears it.
  - `pointFor(bar)` builds the full `TwapCandle` using §1 (f(x), open link, max/min clamp).
  - `update(bar)` returns `TwapCandle | null`.
- `computeTwap` returns `TwapCandle[]`.
- **Remove** `TwapPoint`. Callers use `close` where they used `value`.

### 3.2 `hooks/useTwap.ts`
- The return type changes to `{ candles: TwapCandle[]; live: TwapCandle | null }`. The
  logic doesn't change.

### 3.3 `components/CandleChart.tsx`
- Replace the `LineSeries` with a `Candlestick` series in pane 1, **created when TWAP turns
  on and removed when it turns off**. Today the line is created once and hidden; that won't
  work here, because a hidden series still keeps its pane.
  - Keep a `twapSeriesRef`. An effect keyed on `twap !== null` adds or removes the series,
    then sets the stretch factors and applies the current price format.
  - The history effect calls `setData(candles)`. The live effect calls `update(live)` with
    the existing `time >= lastTwapTime` guard.
- Crosshair: `param.seriesData.get(twapSeries)` now gives `CandlestickData`, so `onHover`
  passes `TwapCandle | null` instead of a number.
- Data attributes: `data-twap-points` becomes the candle count, and a new
  `data-panes={chart.panes().length}` lets e2e check that the pane appears and disappears.
- Remove `CHART_COLORS.twap` (line). Add `twapUp` / `twapDown`.

### 3.4 `components/ChartShell.tsx` and `components/OhlcLegend.tsx`
- Hover state becomes `{ bar, twap: TwapCandle | null }`. `currentTwap` becomes the forming `TwapCandle`.
- `OhlcLegend` gets `twap?: TwapCandle | null`, renders its O/H/L/C in amber, and keeps
  `formatChange(twap.close, bar.close)`.

### 3.5 Unchanged
Toggle, modes, `?twap=` and cookie, session anchors, closed-bar skipping, the mock, the
server and the API.

---

## 4. Build order (commits)

| # | Step | Files | Done when |
|---|---|---|---|
| 1 | TWAP candle maths and tests | `lib/twap.ts`, `tests/unit/twap.test.ts` | §5 unit cases pass. `close` equals the old line values (regression check) |
| 2 | Chart pane and candle series | `CandleChart.tsx`, `useTwap.ts`, `ChartShell.tsx` | Candles draw in a lower pane and follow ticks; Off removes the pane (`npm run dev`, mock) |
| 3 | Legend | `OhlcLegend.tsx`, `ChartShell.tsx` | Hover shows the TWAP candle's OHLC and close vs TWAP |
| 4 | E2E updates | `tests/e2e/twap.spec.ts` | Passes on mock and fake-Chainlink |
| 5 | Docs | `README.md`, `TWAP_PLAN.md` (pointer), this file's status | — |
| 6 | Verify and ship | — | Lint, typecheck, unit and e2e green. Screenshots at desktop and 375px. Merge to `main` (Railway auto-deploys). Check the live URL |

---

## 5. Tests

**Unit (`tests/unit/twap.test.ts`):**
- **Regression:** for the existing fixtures, `computeTwap(...).map(c => c.close)` equals
  the line values the current tests expect.
- Session:
  - The first bar of a session has open = bar.open, and close = tp.
  - The second bar opens at the first bar's close.
  - A session reset breaks the open link.
- Hand-computed candle: S = 30, n = 2 (so open = 15) and a bar with O/H/L/C 20/40/10/30
  (tp = 26.67) gives close (30 + 26.67) / 3 = 18.89, high max(15, 18.89, 70/3) = 23.33 and
  low min(15, 18.89, 40/3) = 13.33.
- **Gap clamp:** a bar entirely above the previous TWAP still has high ≥ max(open, close)
  and low ≤ min(open, close).
- **Valid OHLC property:** for seeded random series in every mode, every candle has
  low ≤ min(open, close) ≤ max(open, close) ≤ high.
- Rolling:
  - The first candle (at the Nth bar) opens at f(bar.open).
  - Later candles open at the previous close.
  - Skipped closed bars don't break the open link.
- Live:
  - Same-time updates recompute the whole forming candle.
  - The existing "history and live agree" test compares **full candles**, not just values.

**E2E (`tests/e2e/twap.spec.ts`):**
- By default, `data-panes` is 2 and `data-twap-points > 0`. The legend shows the TWAP
  O/H/L/C values.
- Off: `data-panes` is 1 and `twap=off` is in the URL. Back on: 2 again.
- The rolling 20 warm-up check still holds (bars − candles = 19 for crypto).
- The live forming TWAP candle changes within 15s.
- Equities skip closed bars (candles < bars / 2).

---

## 6. Risks

| Risk | Mitigation |
|---|---|
| TWAP candles mistaken for price candles | A separate pane, amber palette, `TWAP` axis title, and the legend labels them `TWAP`. |
| Session candles look like flat dashes late in the day | Expected (§1.2). Rolling modes stay available, and the default is an open question (§7). |
| The wick could be read as an observed range | The wick shows how far the TWAP *could* move. It's described in the toggle's `title` text and in this doc. |
| Invalid OHLC throws in Lightweight Charts | The max/min clamp (§1), plus the property test. |
| The pane flickers when switching symbol or timeframe | The series is only added or removed when TWAP turns on or off. Symbol and timeframe changes just call `setData`. |
| The price pane shrinks on small screens | A 3:1 stretch. If 375px looks cramped, step 6 screenshots will show it; reduce the TWAP pane to 1:4 then. |

## 7. Open questions (not blocking; defaults in brackets)

1. Should the default mode switch to **Rolling 20** now that TWAP is candles? [Keep Session]
2. Keep a **thin TWAP line on the price pane** as well, so the distance from price is still
   visible at a glance? [No, candles only, as asked]
3. A small **legend inside the TWAP pane** instead of the main legend? [No]
4. **Draggable divider** between the panes? Lightweight Charts v5 supports pane resizing. [Default behaviour:
   resizable. Built with a styled divider in the border colour, because the default looked like a bright line]

## 8. Out of scope
- Price-minus-TWAP deviation candles (the other option, not chosen).
- Tick-recorded TWAP high/low (would need per-tick history, which the API doesn't keep).
- Any server or API change.
