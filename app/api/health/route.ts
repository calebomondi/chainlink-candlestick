import { connection } from "next/server";
import { providerNameFromEnv } from "@/lib/providers";

/**
 * GET /api/health → 200 while the process is up. Used by the Railway health check.
 * Doesn't call Chainlink, so an upstream outage doesn't fail deploys.
 */
export async function GET() {
  await connection(); // run per request, never prerendered at build
  return Response.json({ ok: true, provider: providerNameFromEnv() });
}
