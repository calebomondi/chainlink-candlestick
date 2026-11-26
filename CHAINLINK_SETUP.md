# Chainlink Setup: Testnet and Mainnet

How to get Chainlink Data Streams **Candlestick API** credentials and point this app at
real data. Start on testnet, confirm everything works, then move to mainnet.

Sources: [Sign up for Data Streams](https://docs.chain.link/data-streams/sign-up),
[Candlestick API reference](https://docs.chain.link/data-streams/reference/candlestick-api),
[Authentication](https://docs.chain.link/data-streams/reference/data-streams-api/authentication).
Checked against the docs on 2026-11-27.

---

## At a glance

| | Testnet | Mainnet |
|---|---|---|
| `CHAINLINK_API_BASE` | `https://priceapi.testnet-dataengine.chain.link` | `https://priceapi.dataengine.chain.link` |
| Login | Username + Candlestick API key | Username + Candlestick API key |
| Credentials | Testnet keys work **only** on testnet | Mainnet keys |
| Cost | Not documented (see [Step 4](#step-4-run-the-api-check-on-testnet)) | From $150/month per feed, or bundles |
| Use it for | Checking API behaviour and the code path | Real market prices |

Changing networks needs **no code changes**. Only the variables in `.env.local` change.

> **Tested 2026-11-26:** a key made in the self-service portal is a **mainnet** key.
> Against testnet, `/authorize` returns **404 `user not found`**, and against mainnet it works.
> The Chainlink docs don't mention this. For testnet you need separate credentials from
> Chainlink (see [Getting testnet access](#getting-testnet-access-if-the-portal-key-is-mainnet-only)).
> Otherwise, go straight to [Step 7](#step-7-switch-the-app-to-mainnet) and use the mainnet address.

---

## Step 1: Create an account

1. Go to [app.chain.link](https://app.chain.link/).
2. Sign up, which also creates an organization, or sign in.
3. Have a card or other payment method ready. Feed subscriptions are billed through Stripe.

## Step 2: Generate the API key

1. In the left sidebar, click **Data Streams**. It has three tabs: **Home**, **Credentials** and **Billing**.
2. On **Home**, click **Create API Key**.
3. Tick **I accept the Chainlink Data Streams Terms of Service**, then click **Generate**.
4. The **Credentials** tab shows the values **only once**. Copy them right away into a
   password manager:

| Portal field | What it's for | `.env.local` variable |
|---|---|---|
| **Data Streams Username** | Your user ID for both services | `CHAINLINK_USER_ID` |
| **API Key** | Password for the **Candlestick API**, which this app uses | `CHAINLINK_API_KEY` |
| **HMAC Secret** | Password for the core Data Streams service (Go SDK / reports) | not used here. Keep it anyway |

> ⚠️ Don't put the HMAC Secret in `CHAINLINK_API_KEY`. The two passwords aren't
> interchangeable, and logging in with the wrong one fails.

**Lost them?** Click **Rotate Credentials** to get new ones. That cancels the old ones
**immediately**, so update `.env.local` everywhere the app runs.

## Step 3: Configure the app for testnet

```bash
cd chainlink-candlestick
npm install
cp .env.example .env.local
```

Edit `.env.local`:

```bash
PRICE_PROVIDER=chainlink
CHAINLINK_API_BASE=https://priceapi.testnet-dataengine.chain.link
CHAINLINK_USER_ID=<Data Streams Username>
CHAINLINK_API_KEY=<API Key>
```

`.env*` files are ignored by git (only `.env.example` is committed). Don't commit real
keys or paste them into chat or issues.

## Step 4: Run the API check on testnet

**Don't pay for a feed yet.** First see what the key can reach:

```bash
npm run check:chainlink
```

The check only reads data. It logs in, lists groups and symbols, pulls history for sample
symbols and listens to the live stream for about 20s (change that with
`CHECK_STREAM_SECONDS=60`). It never prints credentials or tokens.

How to read the result:

| What you see | What it means | Next step |
|---|---|---|
| Login works, symbols are listed, history and ticks arrive | You have testnet access | Go to [Step 5](#step-5-run-the-app-on-testnet) |
| Login works but no symbols, empty history or no ticks | The key is valid but has no feeds on this network | Subscribe to a feed (Step 6), or the key may be mainnet-only. Try the mainnet address |
| `authorize status 404` / `user not found for id …` | Your username isn't registered on this network. A portal key that gets 404 on testnet is a mainnet key | Switch to the mainnet address ([Step 7](#step-7-switch-the-app-to-mainnet)) and run the check again, or ask Chainlink for testnet keys (below) |
| `authorize status 400` / `invalid user id` | `CHAINLINK_USER_ID` isn't a UUID | Copy the **Data Streams Username** exactly as shown in the portal |
| `Authorization failed` (401) | The key doesn't work on testnet, or the wrong password is in the API key variable | Check the API key isn't the HMAC Secret. Then try the mainnet address. If that works, the key is mainnet-only |

Keep the output. It answers the open questions in [PLAN.md §9](./PLAN.md): stream
framing, bar time and 4H alignment, price scaling for forex and equities, window limits,
ordering, and token lifetime. If any answer differs from what the code assumes, the
code needs adjusting before you rely on the chart.

## Step 5: Run the app on testnet

```bash
npm run dev        # http://localhost:3000
```

Things to check:
- The **MOCK DATA** badge is gone and the status dot shows **live**.
- The symbol picker lists the groups and symbols that Chainlink returned.
- All four timeframes (5m / 15m / 1H / 4H) load. Scrolling left loads older bars.
- The current candle moves about once a second.

Testnet prices may not match the real market, and testnet may have fewer feeds. Use it to
check that the app works, not for real price levels.

### Getting testnet access (if the portal key is mainnet-only)

Ask through [chain.link/contact](https://chain.link/contact?ref_id=datastreams) for
**"Candlestick API testnet credentials"**. Before self-service sign-up existed, contacting
Chainlink was the usual way to get testnet keys. You'll get a separate username and API key
for testnet. Put them in `.env.local` with the testnet address.

---

## Step 6: Subscribe to feeds (mainnet)

Paid subscriptions give you mainnet data.

1. On **Home**, click **Browse Subscriptions**, or go to **Billing → Browse Subscriptions**.
2. The **Streams Catalog** lists each feed's name, Feed ID and monthly price. Use **Search streams** to filter.
3. Tick the feeds you want. The **Checkout** panel shows the **Total Charge**.
4. Click **Confirm Purchase**, then pay on the Stripe page.
5. Once paid, the feed appears under **Available Streams** on **Home**.

Billing terms:
- Individual feeds start at **$150/month**. **Bundles** cover a set of feeds at a lower rate.
- You're billed every **30 days** from the purchase date, with **no proration** (no partial refunds).
- Subscriptions start working **as soon as payment goes through**.
- **Cancelling** (Billing → Request Cancellation) stops the next renewal. The feed keeps working until the period you paid for ends.
- A bundle and an individual subscription to the same feed are billed **separately**, so
  don't double up.
- For custom plans: [chain.link/contact](https://chain.link/contact?ref_id=datastreams).

**To keep costs down,** start with **one** crypto feed (for example ETH/USD). Crypto trades
24/7, so you can test live updates any time. Equity and forex feeds go quiet outside market
hours.

## Step 7: Switch the app to mainnet

Edit `.env.local`:

```bash
PRICE_PROVIDER=chainlink
CHAINLINK_API_BASE=https://priceapi.dataengine.chain.link
CHAINLINK_USER_ID=<mainnet Data Streams Username>
CHAINLINK_API_KEY=<mainnet API Key>
```

Then run the check **again**. The API could behave slightly differently from testnet:

```bash
npm run check:chainlink
npm run dev
```

Check that the symbol picker shows the feeds you subscribed to.

---

## Deploying (later)

The plan's phase 7 deploys to a host that runs one long-lived Node process (Railway, Fly or a VPS), **not**
Vercel serverless, because the live stream needs a connection that stays open. On the host,
set the same four variables (`PRICE_PROVIDER`, `CHAINLINK_API_BASE`, `CHAINLINK_USER_ID`,
`CHAINLINK_API_KEY`) as **secret environment variables**. Don't upload `.env.local`.

Running separate testnet and mainnet deployments (for example staging and production) is
fine. Give each its own credentials.

## Troubleshooting

| Symptom | Likely cause |
|---|---|
| `PRICE_PROVIDER=chainlink needs CHAINLINK_…` on start-up | A variable is missing or empty in `.env.local` |
| 401 / `Authorization failed` | HMAC Secret used instead of the API Key; testnet key on the mainnet address or the other way round; credentials were rotated |
| Login works but the symbol list is empty | No active feed subscription on this network |
| History loads but the current candle never moves | Market closed (equities/forex), or the stream isn't sending ticks. Check the stream section of `check:chainlink` output |
| Status dot stuck on **reconnecting** | The stream keeps dropping. Check the server logs and your network or proxy |
| Everything stopped after rotating credentials | The old keys were cancelled. Update `.env.local` and restart |

## Quick reference

```bash
# Mock (no credentials)
PRICE_PROVIDER=mock

# Testnet
PRICE_PROVIDER=chainlink
CHAINLINK_API_BASE=https://priceapi.testnet-dataengine.chain.link

# Mainnet
PRICE_PROVIDER=chainlink
CHAINLINK_API_BASE=https://priceapi.dataengine.chain.link
```

Restart `npm run dev` after any `.env.local` change.
