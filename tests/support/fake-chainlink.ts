/**
 * Local stand-in for the Chainlink Candlestick API, built from the documented
 * contract (docs.chain.link/data-streams/reference/candlestick-api). Data comes
 * from the mock price path, in upstream shape. Used by unit tests (in-process)
 * and e2e/dev runs (`npm run fake-chainlink`).
 *
 * Knobs (all on `FakeChainlink`): token lifetime, forcing 401s, stream framing,
 * dropping or stalling streams, and counters for assertions.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { MOCK_GROUPS, MOCK_SYMBOLS, mockHistoryRows, mockStreamMessage, isMarketOpen } from "@/lib/providers/mock";
import { ProviderError } from "@/lib/providers/types";
import { isTimeframe } from "@/lib/timeframes";

export const FAKE_USER = "fake-user";
export const FAKE_KEY = "fake-key";

/** How stream messages are written: one per line, back to back, or split at random byte offsets. */
export type Framing = "ndjson" | "concat" | "split";

export interface FakeOptions {
  tokenLifetimeSec?: number;
  framing?: Framing;
  heartbeatMs?: number;
  tickMs?: number;
}

export class FakeChainlink {
  readonly server: Server;
  tokenLifetimeSec: number;
  framing: Framing;
  heartbeatMs: number;
  tickMs: number;
  /** Return 401 for the next N authenticated requests regardless of token. */
  force401 = 0;
  /** Stop writing to open streams (simulates a silent dead connection). */
  stallStreams = false;
  readonly counts = { authorize: 0, history: 0, streams: 0, symbolInfo: 0, groups: 0 };
  /** Every `/history/rows` query, for window assertions. */
  readonly historyQueries: { symbol: string; resolution: string; from: number; to: number }[] = [];
  private readonly tokens = new Map<string, number>(); // token -> expiry (unix s)
  private readonly streams = new Set<ServerResponse>();
  private nextToken = 1;

  constructor(opts: FakeOptions = {}) {
    this.tokenLifetimeSec = opts.tokenLifetimeSec ?? 3600;
    this.framing = opts.framing ?? "split";
    this.heartbeatMs = opts.heartbeatMs ?? 5000;
    this.tickMs = opts.tickMs ?? 1000;
    this.server = createServer((req, res) => this.handle(req, res).catch((err) => this.fail(res, 500, String(err))));
  }

  listen(port = 0): Promise<string> {
    return new Promise((resolve) => {
      this.server.listen(port, "127.0.0.1", () => {
        const addr = this.server.address();
        resolve(`http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : port}`);
      });
    });
  }

  async close(): Promise<void> {
    this.dropStreams();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  /** Close every open stream (simulates the upstream dropping connections). */
  dropStreams(): void {
    for (const res of this.streams) res.destroy();
    this.streams.clear();
  }

  expireAllTokens(): void {
    for (const t of this.tokens.keys()) this.tokens.set(t, 0);
  }

  private fail(res: ServerResponse, status: number, message: string) {
    if (res.headersSent) return res.destroy();
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ s: "error", errmsg: message }));
  }

  private json(res: ServerResponse, body: unknown) {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(body));
  }

  private authorized(req: IncomingMessage): boolean {
    if (this.force401 > 0) {
      this.force401--;
      return false;
    }
    const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];
    const exp = token ? this.tokens.get(token) : undefined;
    return exp !== undefined && exp > Date.now() / 1000;
  }

  private async handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? "/", "http://fake");
    const q = url.searchParams;

    if (req.method === "POST" && url.pathname === "/api/v1/authorize") {
      this.counts.authorize++;
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const form = new URLSearchParams(raw);
      if (!form.get("login") || !form.get("password")) return this.fail(res, 400, "Parse error - Login: missing required field");
      if (form.get("login") !== FAKE_USER) return this.fail(res, 404, `Not found - user not found for id ${form.get("login")}`);
      if (form.get("password") !== FAKE_KEY) return this.fail(res, 401, "Unauthorized - Invalid credentials");
      const token = `tok-${this.nextToken++}`;
      const expiration = Math.floor(Date.now() / 1000) + this.tokenLifetimeSec;
      this.tokens.set(token, expiration);
      return this.json(res, { s: "ok", d: { access_token: token, expiration } });
    }

    if (req.method !== "GET") return this.fail(res, 405, "Method not allowed");
    if (!this.authorized(req)) return this.fail(res, 401, "Unauthorized - Authorization header is required");

    switch (url.pathname) {
      case "/api/v1/groups":
        this.counts.groups++;
        // Includes the documented duplicate-ish "equity" group.
        return this.json(res, { s: "ok", d: { groups: [...MOCK_GROUPS, "equity"].map((id) => ({ id })) } });

      case "/api/v1/symbol_info": {
        this.counts.symbolInfo++;
        const group = q.get("group") ?? "";
        const syms = MOCK_SYMBOLS.filter((s) => s.group === (group === "equity" ? "equities" : group));
        return this.json(res, {
          s: "ok",
          symbol: syms.map((s) => s.symbol),
          currency: syms.map((s) => s.quote),
          "base-currency": syms.map((s) => s.base),
        });
      }

      case "/api/v1/history/rows": {
        this.counts.history++;
        const symbol = q.get("symbol") ?? "";
        const resolution = q.get("resolution") ?? "";
        const from = Number(q.get("from"));
        const to = Number(q.get("to"));
        if (!symbol || !resolution || !q.has("from") || !q.has("to")) return this.fail(res, 400, "Parse error: missing required field");
        if (!isTimeframe(resolution)) return this.fail(res, 400, "Parse error: unsupported resolution");
        this.historyQueries.push({ symbol, resolution, from, to });
        try {
          const rows = mockHistoryRows(symbol, resolution, from, to, Math.floor(Date.now() / 1000));
          return this.json(res, { s: "ok", candles: rows });
        } catch (err) {
          if (err instanceof ProviderError) return this.fail(res, err.status, err.status === 404 ? "Not found- Could not find feedID for symbol" : err.message);
          throw err;
        }
      }

      case "/api/v1/streaming":
        return this.stream(q.get("symbol") ?? "", res);

      default:
        return this.fail(res, 404, "Not found");
    }
  }

  private stream(symbolParam: string, res: ServerResponse) {
    const symbols = symbolParam.split(",").filter(Boolean);
    if (symbols.length === 0) return this.fail(res, 400, "Parse error xxx: One of symbol or feedId must be provided");
    if (symbols.some((s) => !MOCK_SYMBOLS.some((m) => m.symbol === s))) return this.fail(res, 404, "Not found- Could not find feedID for symbol");

    this.counts.streams++;
    res.writeHead(200, { "Content-Type": "application/json", "Transfer-Encoding": "chunked" });
    this.streams.add(res);

    let pending = "";
    const write = (obj: unknown) => {
      if (this.stallStreams || res.destroyed) return;
      const text = JSON.stringify(obj) + (this.framing === "ndjson" ? "\n" : "");
      if (this.framing !== "split") return void res.write(text);
      // Flush a random-length prefix, keeping the rest for the next write: objects arrive split and glued.
      pending += text;
      const cut = Math.floor(Math.random() * pending.length);
      res.write(pending.slice(0, cut));
      pending = pending.slice(cut);
    };

    const ticker = setInterval(() => {
      const t = Math.floor(Date.now() / 1000);
      for (const s of symbols) {
        const sym = MOCK_SYMBOLS.find((m) => m.symbol === s)!;
        if (isMarketOpen(sym.group, t)) write(mockStreamMessage(s, t));
      }
    }, this.tickMs);
    const heartbeat = setInterval(() => write({ heartbeat: Math.floor(Date.now() / 1000) }), this.heartbeatMs);
    write({ heartbeat: Math.floor(Date.now() / 1000) });

    res.on("close", () => {
      clearInterval(ticker);
      clearInterval(heartbeat);
      this.streams.delete(res);
    });
  }
}

// `tsx tests/support/fake-chainlink.ts [port]` runs it standalone.
if (process.argv[1] && /fake-chainlink\.ts$/.test(process.argv[1])) {
  const port = Number(process.argv[2] ?? process.env.FAKE_CHAINLINK_PORT ?? 4010);
  const fake = new FakeChainlink({ framing: (process.env.FAKE_FRAMING as Framing) ?? "split" });
  fake.listen(port).then((url) => console.log(`Fake Chainlink API on ${url} (login ${FAKE_USER} / ${FAKE_KEY})`));
}
