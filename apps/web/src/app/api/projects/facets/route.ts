import { withApiErrors } from "@/lib/api-error";
import { accessResolver, listCacheControl, listFields, publicFilters } from "@/lib/access";
import { getCurrentUser } from "@/lib/auth";
import { parseFilters } from "@/lib/filters";
import { locationFacets } from "@/lib/projects";
import { limitOrNull } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

/**
 * GET /api/projects/facets?district=&taluka=&locality=&<other filters> → Taluka / Locality / Village options, plus
 * district / status / type / completion-year / unit counts narrowed by the other filters (lib/projects filterFacets).
 * Counts only; for public visitors filters on locked values are dropped (lib/access publicFilters), so the counts
 * cannot be used to infer them.
 */
async function handleGet(req: Request): Promise<Response> {
  const limited = await limitOrNull("facets", 240, 60_000);
  if (limited) return limited;
  const r = await accessResolver(await getCurrentUser());
  const f = publicFilters(parseFilters(new URL(req.url).searchParams), r);
  const c = listFields(r);
  return Response.json(await locationFacets(f, { hideAddress: !c.address, allow: { type: c.type, completion: c.completion, units: c.units } }), { headers: { "Cache-Control": listCacheControl(r, "public, max-age=120") } });
}

export const GET = withApiErrors(handleGet);
