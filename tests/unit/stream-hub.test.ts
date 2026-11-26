import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StreamHub } from "@/lib/server/stream-hub";
import type { PriceProvider, StreamStatus, Tick } from "@/lib/providers/types";

/** Fake provider that records subscriptions and lets tests push ticks/status. */
function fakeProvider() {
  const subs: { symbols: string[]; onTick: (t: Tick) => void; onStatus: (s: StreamStatus) => void; active: boolean }[] = [];
  const provider = {
    name: "mock",
    groups: async () => [],
    symbols: async () => [],
    history: async () => [],
    subscribe(symbols: string[], onTick: (t: Tick) => void, onStatus: (s: StreamStatus) => void) {
      const sub = { symbols, onTick, onStatus, active: true };
      subs.push(sub);
      return () => {
        sub.active = false;
      };
    },
  } satisfies PriceProvider;
  const active = () => subs.filter((s) => s.active);
  return { provider, subs, active };
}

const tick = (symbol: string, price = 1): Tick => ({ symbol, price, time: 1 });
const client = () => ({ ticks: [] as Tick[], statuses: [] as StreamStatus[], onTick(t: Tick) { this.ticks.push(t); }, onStatus(s: StreamStatus) { this.statuses.push(s); } });

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("StreamHub", () => {
  it("opens one upstream for many clients and fans ticks out by symbol", () => {
    const { provider, subs, active } = fakeProvider();
    const hub = new StreamHub(provider, { growDebounceMs: 100 });
    const a = client();
    const b = client();
    hub.add(["BTCUSD"], a);
    hub.add(["BTCUSD", "ETHUSD"], b);
    expect(subs).toHaveLength(0); // debounced
    vi.advanceTimersByTime(100);

    expect(active()).toHaveLength(1);
    expect(active()[0].symbols).toEqual(["BTCUSD", "ETHUSD"]);
    active()[0].onTick(tick("BTCUSD"));
    active()[0].onTick(tick("ETHUSD"));
    expect(a.ticks.map((t) => t.symbol)).toEqual(["BTCUSD"]);
    expect(b.ticks.map((t) => t.symbol)).toEqual(["BTCUSD", "ETHUSD"]);
  });

  it("forwards upstream status to clients and gives newcomers the current status", () => {
    const { provider, active } = fakeProvider();
    const hub = new StreamHub(provider, { growDebounceMs: 0 });
    const a = client();
    hub.add(["BTCUSD"], a);
    vi.advanceTimersByTime(0);
    active()[0].onStatus("live");
    expect(a.statuses).toEqual(["reconnecting", "live"]);

    const b = client();
    hub.add(["BTCUSD"], b);
    expect(b.statuses).toEqual(["live"]);
    active()[0].onStatus("stale");
    expect(a.statuses.at(-1)).toBe("stale");
    expect(b.statuses.at(-1)).toBe("stale");
  });

  it("reconnects upstream only when a new symbol is needed", () => {
    const { provider, subs } = fakeProvider();
    const hub = new StreamHub(provider, { growDebounceMs: 0 });
    hub.add(["BTCUSD", "ETHUSD"], client());
    vi.advanceTimersByTime(0);
    hub.add(["ETHUSD"], client()); // already covered
    vi.advanceTimersByTime(0);
    expect(subs).toHaveLength(1);
    hub.add(["SOLUSD"], client());
    vi.advanceTimersByTime(0);
    expect(subs).toHaveLength(2);
    expect(hub.subscribedSymbols).toEqual(["BTCUSD", "ETHUSD", "SOLUSD"]);
  });

  it("drops unwatched symbols lazily and closes upstream when everyone leaves", () => {
    const { provider, active } = fakeProvider();
    const hub = new StreamHub(provider, { growDebounceMs: 0, shrinkDelayMs: 1000 });
    const removeA = hub.add(["BTCUSD"], client());
    const removeB = hub.add(["ETHUSD"], client());
    vi.advanceTimersByTime(0);

    removeB();
    vi.advanceTimersByTime(999);
    expect(hub.subscribedSymbols).toEqual(["BTCUSD", "ETHUSD"]); // not yet
    vi.advanceTimersByTime(1);
    expect(hub.subscribedSymbols).toEqual(["BTCUSD"]);

    removeA();
    vi.advanceTimersByTime(1000);
    expect(active()).toHaveLength(0);
    expect(hub.clientCount).toBe(0);
  });

  it("cancels a pending shrink if the symbol comes back (symbol switch back and forth)", () => {
    const { provider, subs } = fakeProvider();
    const hub = new StreamHub(provider, { growDebounceMs: 0, shrinkDelayMs: 1000 });
    const remove = hub.add(["BTCUSD"], client());
    vi.advanceTimersByTime(0);
    remove();
    hub.add(["BTCUSD"], client());
    vi.advanceTimersByTime(5000);
    expect(subs).toHaveLength(1);
  });

  it("close() tears everything down", () => {
    const { provider, active } = fakeProvider();
    const hub = new StreamHub(provider, { growDebounceMs: 0 });
    hub.add(["BTCUSD"], client());
    vi.advanceTimersByTime(0);
    hub.close();
    expect(active()).toHaveLength(0);
    expect(hub.clientCount).toBe(0);
  });
});
