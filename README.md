# Chainlink Candlestick

Live candlestick chart (TradingView Lightweight Charts v5) backed by the
Chainlink Data Streams Candlestick API, with 5m / 15m / 1H / 4H timeframes.
See [PLAN.md](./PLAN.md) for the design and build phases.

## Features

- 5m / 15m / 1H / 4H candlesticks with a searchable, grouped symbol picker
- Live updates: one shared upstream stream on the server, SSE to the browser, ticks
  aggregated into the current bar; official bars re-fetched ~70s after each close
- Scroll left to load older history; OHLC readout on hover; change since the session open
- TWAP (session or rolling 20/50 bars) drawn as candles in a resizable pane below the price chart,
  updating live; the legend shows the TWAP candle and the close's distance from it. Closed-market
  bars are skipped for forex and equities. See [TWAP_PLAN.md](./TWAP_PLAN.md) and
  [TWAP_CANDLES_PLAN.md](./TWAP_CANDLES_PLAN.md)
- Shareable `?symbol=&tf=&twap=` URLs; the last view is remembered (cookie)
- `PRICE_PROVIDER=mock` runs everything on a deterministic simulated feed (no credentials)

## Setup

Requires Node 24.

```bash
npm install
cp .env.example .env.local   # PRICE_PROVIDER=mock works without credentials
npm run dev                  # http://localhost:3000
```

## Getting Chainlink credentials

Full testnet → mainnet walkthrough: [CHAINLINK_SETUP.md](./CHAINLINK_SETUP.md).

Chainlink runs a self-service portal ([docs](https://docs.chain.link/data-streams/sign-up)):

1. Sign in or create an account at [app.chain.link](https://app.chain.link/).
2. Open **Data Streams** in the left sidebar.
3. On **Home**, click **Create API Key**, accept the Terms of Service, and click **Generate**.
4. The **Credentials** tab shows them **once**. Copy them immediately:
   - **Data Streams Username** → `CHAINLINK_USER_ID`
   - **API Key** → `CHAINLINK_API_KEY` (the Candlestick API key, not the HMAC secret)
5. Feeds are paid subscriptions (from $150/month per feed, or bundles) under **Billing → Browse Subscriptions**.
   For anything custom, use [chain.link/contact](https://chain.link/contact?ref_id=datastreams).

Then put them in `.env.local` with `PRICE_PROVIDER=chainlink`, and run the API check:

```bash
npm run check:chainlink   # answers the PLAN.md §9 open questions against the real API
npm run dev
```

**Rotate Credentials** in the portal invalidates the old ones immediately.

## Running against a fake Chainlink API

`tests/support/fake-chainlink.ts` implements the documented API (auth, groups, symbol
info, history rows, chunked streaming) on top of the mock price path, so the real
provider can run without credentials:

```bash
npm run fake-chainlink 4010   # login fake-user / fake-key
PRICE_PROVIDER=chainlink CHAINLINK_API_BASE=http://127.0.0.1:4010 \
  CHAINLINK_USER_ID=fake-user CHAINLINK_API_KEY=fake-key npm run dev
```

The e2e suite runs against both the mock provider and the Chainlink provider on this fake.

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Dev server |
| `npm run build` / `npm start` | Production build and server |
| `npm run lint` | ESLint |
| `npm run typecheck` | TypeScript check |
| `npm test` | Unit tests (vitest) |
| `npm run test:e2e` | Build, then end-to-end tests against the mock provider and the Chainlink provider on a fake API. First run: `npx playwright install chromium` |
| `npm run fake-chainlink [port]` | Fake Chainlink Candlestick API (default port 4010) |
| `npm run check:chainlink` | Probe the real API for the PLAN.md §9 questions (needs credentials) |
