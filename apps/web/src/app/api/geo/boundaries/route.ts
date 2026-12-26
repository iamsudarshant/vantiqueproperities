import { withApiErrors } from "@/lib/api-error";
import { query } from "@/lib/db";
import { limitOrNull } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

/**
 * GET /api/geo/boundaries?level=district|taluka → GeoJSON FeatureCollection (OSM, ODbL).
 * Large payload, cached for a day by browsers: a map load needs 2 requests, so 30/min per IP is generous.
 */
async function handleGet(req: Request): Promise<Response> {
  const limited = await limitOrNull("geo-boundaries", 30, 60_000);
  if (limited) return limited;
  const level = new URL(req.url).searchParams.get("level") === "taluka" ? "taluka" : "district";
  const rows = await query<{ id: number; name: string; slug: string; g: string; label_lat: string | null; label_lng: string | null }>(
    `SELECT a.id, a.name, a.slug, b.boundary g, a.label_lat, a.label_lng
       FROM geo_boundaries b JOIN geo_areas a ON a.id = b.area_id WHERE a.level = ? AND a.is_published = 1`,
    [level],
  );
  return Response.json(
    {
      type: "FeatureCollection",
      attribution: "© OpenStreetMap contributors (ODbL)",
      features: rows.map((r) => ({
        type: "Feature",
        id: Number(r.id),
        geometry: JSON.parse(r.g),
        properties: { name: r.name, slug: r.slug, level, labelLat: r.label_lat == null ? null : Number(r.label_lat), labelLng: r.label_lng == null ? null : Number(r.label_lng) },
      })),
    },
    { headers: { "Cache-Control": "public, max-age=86400" } },
  );
}

export const GET = withApiErrors(handleGet);
