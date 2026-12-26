import { withApiErrors } from "@/lib/api-error";
import { accessResolver, listCacheControl } from "@/lib/access";
import { getCurrentUser } from "@/lib/auth";
import { suggest } from "@/lib/projects";
import { limitOrNull } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

/**
 * GET /api/search/suggest?q= → projects, developers, localities, RERA IDs (at most 15). A project's short street
 * address is shown only where the public-access policy allows it (header.address); otherwise its taluka.
 */
async function handleGet(req: Request): Promise<Response> {
  const limited = await limitOrNull("suggest", 240, 60_000);
  if (limited) return limited;
  const r = await accessResolver(await getCurrentUser());
  const q = new URL(req.url).searchParams.get("q") ?? "";
  return Response.json({ items: await suggest(q, { showAddress: (id) => r.of(id)["header.address"] }) }, { headers: { "Cache-Control": listCacheControl(r, "public, max-age=300") } });
}

export const GET = withApiErrors(handleGet);
