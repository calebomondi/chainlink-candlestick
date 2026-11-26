import type { NextRequest } from "next/server";
import { getProvider } from "@/lib/providers";
import { errorResponse, json } from "@/lib/server/http";
import { getCatalog } from "@/lib/server/symbols";


/** GET /api/symbols?group= — all symbols, optionally filtered to one group. */
export async function GET(request: NextRequest) {
  try {
    const group = request.nextUrl.searchParams.get("group");
    const { symbols } = await getCatalog(getProvider());
    return json({ symbols: group ? symbols.filter((s) => s.group === group) : symbols });
  } catch (err) {
    return errorResponse(err);
  }
}
