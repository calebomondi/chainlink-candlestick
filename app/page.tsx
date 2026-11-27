import { cookies } from "next/headers";
import { connection } from "next/server";
import { Suspense } from "react";
import { ChartShell } from "@/components/ChartShell";
import { getProvider, providerNameFromEnv } from "@/lib/providers";
import { getCatalog } from "@/lib/server/symbols";
import { LAST_VIEW_COOKIE, parseLastView } from "@/lib/last-view";
import { DEFAULT_TIMEFRAME, isTimeframe } from "@/lib/timeframes";
import { DEFAULT_TWAP_MODE, parseTwapMode } from "@/lib/twap";

const PREFERRED_DEFAULTS = ["ETHUSD", "BTCUSD"];

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export default function Home({ searchParams }: PageProps<"/">) {
  return (
    <>
      <h1 className="visually-hidden">Chainlink Candlestick</h1>
      {/* searchParams and the symbol catalog are request-time data, so they stream in under Suspense. */}
      <Suspense fallback={<div className="shell-loading" role="status">Loading…</div>}>
        <ChartPage searchParams={searchParams} />
      </Suspense>
    </>
  );
}

async function ChartPage({ searchParams }: Pick<PageProps<"/">, "searchParams">) {
  const params = await searchParams;
  // The catalog comes from an in-memory, time-based cache, so this must run per request.
  await connection();
  let catalog;
  try {
    catalog = await getCatalog(getProvider());
  } catch (err) {
    console.error("Failed to load symbols", err);
    return (
      <main className="fatal">
        <p>Couldn&apos;t load the symbol list. Check the server configuration and try again.</p>
      </main>
    );
  }

  // URL params win; otherwise reopen the last view from the cookie.
  const lastView = parseLastView((await cookies()).get(LAST_VIEW_COOKIE)?.value);
  const known = new Set(catalog.symbols.map((s) => s.symbol));
  const requested = first(params.symbol)?.toUpperCase() ?? lastView?.symbol;
  const symbol =
    requested && known.has(requested)
      ? requested
      : (PREFERRED_DEFAULTS.find((s) => known.has(s)) ?? catalog.symbols[0]?.symbol ?? "");
  const tfParam = first(params.tf)?.toLowerCase() ?? lastView?.tf;
  const tf = isTimeframe(tfParam) ? tfParam : DEFAULT_TIMEFRAME;
  const twap = parseTwapMode(first(params.twap)?.toLowerCase()) ?? lastView?.twap ?? DEFAULT_TWAP_MODE;

  return (
    <ChartShell
      initialSymbol={symbol}
      initialTf={tf}
      initialTwap={twap}
      symbols={catalog.symbols}
      groups={catalog.groups}
      providerName={providerNameFromEnv()}
    />
  );
}
