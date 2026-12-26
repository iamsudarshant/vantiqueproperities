import { getCurrentUser, hasRole } from "@/lib/auth";
import { crmMetrics, projectCounts } from "@/lib/crm/metrics";
import { canManageCrm } from "@/lib/crm/scope";
import { limitOrNull } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

/**
 * GET /api/admin/crm/metrics - dashboard numbers as JSON (agents and above; anything else is a 404 so the endpoint
 * is not advertised). Agents get figures for their own leads only; project counts are included for editors/admins.
 */
export async function GET() {
  const user = await getCurrentUser();
  if (!user || !hasRole(user, "agent")) return new Response("Not found", { status: 404 });
  const limited = await limitOrNull("crm-api", 120, 60_000);
  if (limited) return limited;
  try {
    const [metrics, projects] = await Promise.all([crmMetrics(user), canManageCrm(user) ? projectCounts() : Promise.resolve(null)]);
    return Response.json(
      { scope: user.role === "agent" ? "own" : "all", metrics, ...(projects ? { projects } : {}) },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (e) {
    console.error("[crm] metrics api", e);
    return Response.json({ error: "Metrics are unavailable." }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
