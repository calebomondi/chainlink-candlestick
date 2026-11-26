import { getProvider } from "@/lib/providers";
import { errorResponse, json } from "@/lib/server/http";
import { getCatalog } from "@/lib/server/symbols";


export async function GET() {
  try {
    const { groups } = await getCatalog(getProvider());
    return json({ groups });
  } catch (err) {
    return errorResponse(err);
  }
}
