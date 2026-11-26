import type { NextRequest } from "next/server";
import { getProvider } from "@/lib/providers";
import type { StreamStatus, Tick } from "@/lib/providers/types";
import { badRequest, errorResponse, json } from "@/lib/server/http";
import { getStreamHub } from "@/lib/server/stream-hub";
import { getCatalog } from "@/lib/server/symbols";

/** Max symbols per browser connection. */
const MAX_SYMBOLS = 10;
/** Keep-alive interval: stops proxies closing idle connections and lets the client detect dead ones. */
const PING_INTERVAL_MS = 15_000;

const encoder = new TextEncoder();

function event(name: string, data: unknown): Uint8Array {
  return encoder.encode(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);
}

/**
 * GET /api/stream?symbols=A,B → text/event-stream (PLAN.md §4.3).
 * Events: `tick` {symbol, price, time}, `status` {status}, `ping` {time}.
 */
export async function GET(request: NextRequest) {
  try {
    const symbols = [...new Set((request.nextUrl.searchParams.get("symbols") ?? "").split(",").map((s) => s.trim()).filter(Boolean))];
    if (symbols.length === 0) return badRequest("bad_symbols", "symbols is required");
    if (symbols.length > MAX_SYMBOLS) return badRequest("bad_symbols", `At most ${MAX_SYMBOLS} symbols per stream`);

    const provider = getProvider();
    const { symbols: known } = await getCatalog(provider);
    const unknown = symbols.filter((s) => !known.some((k) => k.symbol === s));
    if (unknown.length > 0) return json({ error: "unknown_symbol", message: `Unknown symbol(s): ${unknown.join(", ")}` }, 404);

    const hub = getStreamHub(provider);
    let cleanup = () => {};

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        let closed = false;
        const send = (chunk: Uint8Array) => {
          if (closed) return;
          try {
            controller.enqueue(chunk);
          } catch {
            cleanup();
          }
        };

        // Ask EventSource to retry after 3s if the connection drops.
        send(encoder.encode("retry: 3000\n\n"));
        const remove = hub.add(symbols, {
          onTick: (tick: Tick) => send(event("tick", tick)),
          onStatus: (status: StreamStatus) => send(event("status", { status })),
        });
        const ping = setInterval(() => send(event("ping", { time: Date.now() / 1000 })), PING_INTERVAL_MS);

        cleanup = () => {
          if (closed) return;
          closed = true;
          clearInterval(ping);
          remove();
          request.signal.removeEventListener("abort", cleanup);
          try {
            controller.close();
          } catch {
            // already closed
          }
        };
        request.signal.addEventListener("abort", cleanup);
      },
      cancel() {
        cleanup();
      },
    });

    return new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        // no-transform also stops the server's gzip middleware from buffering the stream.
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      },
    });
  } catch (err) {
    return errorResponse(err);
  }
}
