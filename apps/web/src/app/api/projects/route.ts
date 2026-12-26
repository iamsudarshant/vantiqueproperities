import { withApiErrors } from "@/lib/api-error";
import { accessResolver, listCacheControl, PUBLIC_API_MAX_PAGE, publicFilters, redactCards } from "@/lib/access";
import { getCurrentUser } from "@/lib/auth";
import { parseFilters } from "@/lib/filters";
import { listProjects } from "@/lib/projects";
import { limitOrNull } from "@/lib/rate-limit";
import { consumeCardBudget } from "@/lib/security/card-budget";

export const dynamic = "force-dynamic";

/**
 * GET /api/projects?q=&status=&type=&district=&taluka=&zone=&developer=&from=&to=&minUnits=&located=1&sort=&page=
 * Public visitors get cards redacted by the public-access policy (lib/access), filters on locked values dropped and
 * at most PUBLIC_API_MAX_PAGE pages (deeper pages return no items, `X-Result-Capped: 1`) and a daily card budget
 * (lib/security/card-budget.ts; past it: no items, `X-Result-Capped: budget`). Staff: everything.
 */
async function handleGet(req: Request): Promise<Response> {
  const limited = await limitOrNull("projects", 120, 60_000);
  if (limited) return limited;
  const user = await getCurrentUser();
  const r = await accessResolver(user);
  const f = publicFilters(parseFilters(new URL(req.url).searchParams), r);
  const headers: Record<string, string> = { "Cache-Control": listCacheControl(r, "public, max-age=60") };
  if (!r.staff && f.page > PUBLIC_API_MAX_PAGE) {
    const head = await listProjects({ ...f, page: 1 });
    headers["X-Result-Capped"] = "1";
    return Response.json({ ...head, items: [], page: f.page }, { headers });
  }
  const data = await listProjects(f);
  if (!r.staff && !(await consumeCardBudget(user, data.items.length, "/api/projects")).ok) {
    headers["X-Result-Capped"] = "budget";
    headers["Cache-Control"] = "private, no-store";
    return Response.json({ ...data, items: [], capped: "budget" }, { headers });
  }
  return Response.json({ ...data, items: redactCards(data.items, r) }, { headers });
}

export const GET = withApiErrors(handleGet);
