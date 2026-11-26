# Chainlink Candlestick

Live candlestick chart (TradingView Lightweight Charts v5) backed by the
Chainlink Data Streams Candlestick API, with 5m / 15m / 1H / 4H timeframes.
See [PLAN.md](./PLAN.md) for the design and build phases.

## Setup

Requires Node 24.

```bash
npm install
cp .env.example .env.local   # PRICE_PROVIDER=mock works without credentials
npm run dev                  # http://localhost:3000
```

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Dev server |
| `npm run build` / `npm start` | Production build and server |
| `npm run lint` | ESLint |
| `npm run typecheck` | TypeScript check |
| `npm test` | Unit tests (vitest) |
| `npm run test:e2e` | End-to-end tests (Playwright, mock provider). First run: `npx playwright install chromium` |
