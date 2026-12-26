import { getCurrentUser, hasRole } from "@/lib/auth";
import { searchPlaces } from "@/lib/geo/nominatim-search";
import { limitOrNull } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

/**
 * GET /api/admin/geocode?q=… - address search for the admin pin tool (agents and above; anything else is a 404).
 * Calls Nominatim with the search text only (India, MMR viewbox, ≤ 1 request/second, cached); see lib/geo/nominatim-search.
 */
export async function GET(req: Request) {
  const user = await getCurrentUser();
  if (!user || !hasRole(user, "agent")) return new Response("Not found", { status: 404 });
  const limited = await limitOrNull("geocode", 30, 60_000);
  if (limited) return limited;
  const q = new URL(req.url).searchParams.get("q") ?? "";
  if (q.trim().length < 3) return Response.json({ results: [] });
  try {
    const results = await searchPlaces(q);
    return Response.json({ results }, { headers: { "Cache-Control": "private, max-age=300" } });
  } catch {
    return Response.json({ results: [], error: "The address search is unavailable right now. Click the map or paste coordinates instead." }, { status: 502 });
  }
}
