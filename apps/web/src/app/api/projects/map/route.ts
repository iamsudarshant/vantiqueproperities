import { withApiErrors } from "@/lib/api-error";
import { createHash } from "node:crypto";
import { accessResolver, listCacheControl, PUBLIC_MAP_FULL_CAP, PUBLIC_MAP_SLIM_CAP, publicFilters, redactFeatures, redactMapProps, STAFF_MAP_FULL_CAP } from "@/lib/access";
import { getCurrentUser } from "@/lib/auth";
import { parseFilters } from "@/lib/filters";
import { mapPins, mapPoints } from "@/lib/projects";
import { limitOrNull } from "@/lib/rate-limit";
import { consumeCardBudget } from "@/lib/security/card-budget";

export const dynamic = "force-dynamic";

/**
 * GET /api/projects/map?<same filters> → GeoJSON FeatureCollection of located projects only.
 * `slim=1` (main map): pin-only properties, limited to the padded viewport with `view=w,s,e,n`; the popup card of a
 * pin comes from /api/projects/map/cards. Without it: full card properties (small maps' neighbour pins).
 * Callers checked: MapView neighbour pins (bbox), Explorer (slim + view), lib/monitor/checks.ts (status only).
 *
 * Public visitors (owner decision 2026-11-24: never the whole data set in one go):
 *  - full cards: at most PUBLIC_MAP_FULL_CAP features per request WHATEVER bbox/view is sent (a 4-degree `view`
 *    covers the whole MMR), counted (a quarter each) against the daily card budget (lib/security/card-budget.ts);
 *  - slim pins (owner request 2026-12-26, replacing "a `view` is required, 1,000 pins"): every located project in
 *    one response (at most PUBLIC_MAP_SLIM_CAP), with a strong ETag so the browser's cached copy is revalidated with
 *    a 304 instead of downloaded again (Explorer keeps it in Cache Storage);
 *  - pins and cards follow the public-access policy (lib/access: a locked pin is not sent, locked card values are
 *    null) and filters on locked values are dropped.
 * Staff: STAFF_MAP_FULL_CAP full cards when no bbox/view is given; slim pins uncapped. `X-Result-Capped: 1` when cut
 * (contract C10).
 */
async function handleGet(req: Request): Promise<Response> {
  const limited = await limitOrNull("map", 120, 60_000);
  if (limited) return limited;
  const user = await getCurrentUser();
  const r = await accessResolver(user);
  const sp = new URL(req.url).searchParams;
  const f = publicFilters(parseFilters(sp), r);
  const headers: Record<string, string> = { "Cache-Control": listCacheControl(r, "public, max-age=60") };
  if (sp.get("slim") === "1") {
    const pins = await mapPins(f, r.staff ? undefined : PUBLIC_MAP_SLIM_CAP + 1);
    let features = redactFeatures(pins.features, r);
    if (!r.staff && (pins.features.length > PUBLIC_MAP_SLIM_CAP || features.length > PUBLIC_MAP_SLIM_CAP)) {
      features = features.slice(0, PUBLIC_MAP_SLIM_CAP);
      headers["X-Result-Capped"] = "1";
    }
    const body = JSON.stringify({ ...pins, features });
    const etag = `"${createHash("sha1").update(body).digest("base64url")}"`;
    headers.ETag = etag;
    headers["Content-Type"] = "application/json";
    // Revalidate every time (cheap 304), keep serving the cached copy while revalidating.
    headers["Cache-Control"] = r.staff ? "private, no-cache" : "public, max-age=0, must-revalidate";
    const inm = req.headers.get("if-none-match");
    if (inm && inm.split(",").some((t) => t.trim().replace(/^W\//, "") === etag)) return new Response(null, { status: 304, headers });
    return new Response(body, { headers });
  }
  const cap = r.staff ? STAFF_MAP_FULL_CAP : PUBLIC_MAP_FULL_CAP;
  const bounded = r.staff ? !f.bbox && !f.view : true;
  const data = await mapPoints(f, bounded ? cap + 1 : undefined);
  let features = redactFeatures(data.features, r, redactMapProps);
  if (bounded && (data.features.length > cap || features.length > cap)) {
    features = features.slice(0, cap);
    headers["X-Result-Capped"] = "1";
  }
  // A map card weighs a quarter of a list card (popup detail; a project page's neighbour map loads up to 100).
  if (!r.staff && !(await consumeCardBudget(user, features.length / 4, "/api/projects/map")).ok) {
    headers["X-Result-Capped"] = "budget";
    headers["Cache-Control"] = "private, no-store";
    return Response.json({ ...data, features: [] }, { headers });
  }
  return Response.json({ ...data, features }, { headers });
}

export const GET = withApiErrors(handleGet);
