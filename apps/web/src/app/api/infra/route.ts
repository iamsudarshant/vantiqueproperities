import { infraLayer } from "@/lib/infra";
import { limitOrNull } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

/**
 * GET /api/infra?layer=<code> → GeoJSON FeatureCollection.
 *  - Point layers (metro_station | rail_station | airport): Point features,
 *    properties {name, status, year, ref (source URL)} - unchanged.
 *  - Line layer `highway`: LineString features, properties {name, ref (road number, e.g. "NH48"), status, source (OSM way URL)}.
 * Unknown or unpublished layers return an empty collection. A map load requests each layer once (day-cached), so
 * 60/min per IP is generous.
 */
export async function GET(req: Request) {
  const limited = await limitOrNull("infra", 60, 60_000);
  if (limited) return limited;
  const layer = new URL(req.url).searchParams.get("layer") ?? "";
  if (!/^[a-z_]{1,40}$/.test(layer)) return Response.json({ error: "layer required" }, { status: 400 });
  try {
    return Response.json(await infraLayer(layer), { headers: { "Cache-Control": "public, max-age=86400" } });
  } catch (e) {
    console.error("[api/infra]", e instanceof Error ? e.message : e);
    return Response.json({ error: "Infrastructure data is temporarily unavailable." }, { status: 503 });
  }
}
