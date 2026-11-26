import { MockProvider } from "./mock";
import type { PriceProvider } from "./types";

export type ProviderName = "mock" | "chainlink";

export function providerNameFromEnv(env: Record<string, string | undefined> = process.env): ProviderName {
  const raw = (env.PRICE_PROVIDER ?? "mock").trim().toLowerCase();
  if (raw === "mock" || raw === "chainlink") return raw;
  throw new Error(`PRICE_PROVIDER must be "mock" or "chainlink", got "${env.PRICE_PROVIDER}"`);
}

function createProvider(name: ProviderName): PriceProvider {
  if (name === "mock") return new MockProvider();
  // Phase 6 (PLAN.md §8) adds the real client.
  throw new Error("The chainlink provider isn't implemented yet. Use PRICE_PROVIDER=mock for now.");
}

// Kept on globalThis so dev-mode hot reloads don't create a second instance
// (which would mean a second upstream stream once StreamHub exists).
const g = globalThis as typeof globalThis & { __priceProvider?: PriceProvider };

/** The process-wide provider chosen by PRICE_PROVIDER. */
export function getProvider(): PriceProvider {
  return (g.__priceProvider ??= createProvider(providerNameFromEnv()));
}

export type { Candle, PriceProvider, StreamStatus, SymbolInfo, Tick } from "./types";
export { ProviderError } from "./types";
