import { withApiErrors } from "@/lib/api-error";
import { accessResolver, listCacheControl, redactFeatures, redactMapProps } from "@/lib/access";
import { getCurrentUser } from "@/lib/auth";
import { mapCards } from "@/lib/projects";
import { clientIp, limitOrNull } from "@/lib/rate-limit";
import { consumeCardBudget } from "@/lib/security/card-budget";
import { noteSignal } from "@/lib/security/enforce";
import { logSecurityEvent } from "@/lib/security/events";
import { scaled, sharedLimiter } from "@/lib/security/limiter";
import { consumeVisitor } from "@/lib/security/visitor-limit";

export const dynamic = "force-dynamic";

/**
 * Card-id budget per IP: a visitor hovering pins asks for a few hundred cards at most; walking every project id
 * through this endpoint (record enumeration) needs thousands. Weighted by the number of ids requested.
 */
const ID_BUDGET = { name: "map-cards-ids", limit: 1500, windowMs: 10 * 60_000 };

/**
 * GET /api/projects/map/cards?ids=1,2,3 → full popup-card properties for up to 100 located projects. Public visitors
 * get them redacted by the public-access policy (lib/access); a project whose pin is locked is left out.
 */
async function handleGet(req: Request): Promise<Response> {
  const limited = await limitOrNull("map-cards", 240, 60_000);
  if (limited) return limited;
  const ids = [...new Set((new URL(req.url).searchParams.get("ids") ?? "").split(",").map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 100);
  // Owner decision 2026-11-24: anti-scraping budgets apply to signed-out visitors only (a validated session is exempt).
  const user = await getCurrentUser();
  if (ids.length && !user) {
    const ip = await clientIp();
    const r = consumeVisitor(sharedLimiter(), ip, req.headers.get("user-agent"), scaled(ID_BUDGET), ids.length); // per visitor + 10x address ceiling (visitor-limit.ts)
    if (!r.ok) {
      const ctx = { route: "/api/projects/map/cards", ua: req.headers.get("user-agent"), requestId: req.headers.get("x-vp-request-id") };
      logSecurityEvent({ category: "bot", severity: "medium", event: "bot.enumeration", ip, ...ctx, detail: { policy: ID_BUDGET.name, ids: ids.length } });
      noteSignal(ip, { kind: "enumeration" }, ctx);
      noteSignal(ip, { kind: "strike", policy: ID_BUDGET.name }, ctx);
      return Response.json({ error: "Too many requests" }, { status: 429, headers: { "Retry-After": String(r.retryAfterS), "Cache-Control": "no-store" } });
    }
  }
  // Signed-in customers (role 'user') are exempt from the per-IP budget above but have a per-ACCOUNT daily card
  // budget (lib/security/card-budget.ts), so a throwaway sign-up cannot walk every project id; staff: no budget.
  if (ids.length && user && !(await consumeCardBudget(user, ids.length / 4, "/api/projects/map/cards")).ok) {
    return Response.json({ error: "Too many requests" }, { status: 429, headers: { "Retry-After": "3600", "Cache-Control": "no-store" } });
  }
  const access = await accessResolver(user);
  const data = await mapCards(ids);
  return Response.json(
    { ...data, features: redactFeatures(data.features, access, redactMapProps) },
    { headers: { "Cache-Control": listCacheControl(access, "public, max-age=60") } },
  );
}

export const GET = withApiErrors(handleGet);
