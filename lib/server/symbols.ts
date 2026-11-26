import type { PriceProvider, SymbolInfo } from "@/lib/providers/types";
import { cachedLoader, TtlLru } from "./cache";

const TTL_MS = 10 * 60 * 1000;

export interface SymbolCatalog {
  groups: string[];
  symbols: SymbolInfo[];
}

const cache = new TtlLru<SymbolCatalog>(4);
const load = cachedLoader(cache, () => TTL_MS);

/** All groups and their symbols, fetched once per group and cached 10 minutes (PLAN.md §4.4). */
export function getCatalog(provider: PriceProvider): Promise<SymbolCatalog> {
  return load(provider.name, async () => {
    const groups = await provider.groups();
    const perGroup = await Promise.all(groups.map((g) => provider.symbols(g)));
    // A symbol can appear in more than one group; keep the first.
    const seen = new Set<string>();
    const symbols = perGroup.flat().filter((s) => !seen.has(s.symbol) && seen.add(s.symbol));
    return { groups, symbols };
  });
}

export async function isKnownSymbol(provider: PriceProvider, symbol: string): Promise<boolean> {
  const { symbols } = await getCatalog(provider);
  return symbols.some((s) => s.symbol === symbol);
}

/** For tests. */
export function clearCatalogCache(): void {
  cache.clear();
}
