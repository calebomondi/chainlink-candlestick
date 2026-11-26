import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import { GET } from "@/app/api/stream/route";
import { getStreamHub } from "@/lib/server/stream-hub";
import { getProvider } from "@/lib/providers";

const req = (path: string, signal?: AbortSignal) => new NextRequest(new URL(path, "http://localhost"), { signal });

/** Read SSE text until `until` matches or the timeout passes. */
async function readUntil(body: ReadableStream<Uint8Array>, until: RegExp, timeoutMs = 4000): Promise<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  const deadline = Date.now() + timeoutMs;
  while (!until.test(text) && Date.now() < deadline) {
    const { value, done } = await Promise.race([
      reader.read(),
      new Promise<{ value: undefined; done: true }>((r) => setTimeout(() => r({ value: undefined, done: true }), deadline - Date.now())),
    ]);
    if (done) break;
    text += decoder.decode(value, { stream: true });
  }
  reader.releaseLock();
  return text;
}

describe("GET /api/stream", () => {
  it("validates symbols", async () => {
    expect((await GET(req("/api/stream"))).status).toBe(400);
    expect((await GET(req("/api/stream?symbols=NOPE"))).status).toBe(404);
    expect((await GET(req(`/api/stream?symbols=${Array.from({ length: 11 }, (_, i) => `S${i}`).join(",")}`))).status).toBe(400);
  });

  it("streams status and tick events, and unregisters on disconnect", async () => {
    const controller = new AbortController();
    const res = await GET(req("/api/stream?symbols=BTCUSD", controller.signal));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/^text\/event-stream/);
    expect(res.headers.get("cache-control")).toContain("no-transform");

    const text = await readUntil(res.body!, /event: tick\ndata: .*\n\n/);
    expect(text).toMatch(/^retry: 3000\n\n/);
    expect(text).toContain('event: status\ndata: {"status":"live"}');
    const tickLine = text.match(/event: tick\ndata: (.*)\n/)![1];
    const tick = JSON.parse(tickLine);
    expect(tick.symbol).toBe("BTCUSD");
    expect(tick.price).toBeGreaterThan(1000);

    const hub = getStreamHub(getProvider());
    expect(hub.clientCount).toBe(1);
    controller.abort();
    expect(hub.clientCount).toBe(0);
  });
});
