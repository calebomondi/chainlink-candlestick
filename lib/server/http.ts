import { unstable_rethrow } from "next/navigation";
import { ProviderError } from "@/lib/providers/types";

export function json(body: unknown, status = 200, headers: HeadersInit = {}): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store", ...headers } });
}

export function badRequest(code: string, message: string): Response {
  return json({ error: code, message }, 400);
}

/** Map provider/upstream failures to API responses (PLAN.md §4.2). */
export function errorResponse(err: unknown): Response {
  // Let Next.js control-flow errors (prerender bail-out, notFound, …) through.
  unstable_rethrow(err);
  if (err instanceof ProviderError) {
    if (err.status === 404) return json({ error: "unknown_symbol", message: err.message }, 404);
    if (err.status === 400) return json({ error: err.code, message: err.message }, 400);
    // 401s are our credentials failing upstream, which is a server problem, not the caller's.
    return json({ error: "upstream_error", message: "Price source unavailable, try again shortly." }, 502, { "Retry-After": "5" });
  }
  console.error("Unhandled API error", err);
  return json({ error: "internal_error", message: "Something went wrong." }, 500);
}
