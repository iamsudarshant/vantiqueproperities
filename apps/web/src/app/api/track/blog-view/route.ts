import type { NextRequest } from "next/server";
import { z } from "zod";
import { viewExclusion } from "@/lib/analytics/view-filter";
import { getCurrentUser, hasRole } from "@/lib/auth";
import { countPostView } from "@/lib/content/store";
import { limitOrNull } from "@/lib/rate-limit";
import { siteOrigin } from "@/lib/seo/project-jsonld";

export const dynamic = "force-dynamic";

const body = z.object({ p: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER) });
const done = (counted: boolean, reason?: string) =>
  Response.json({ counted, ...(reason ? { reason } : {}) }, { status: 200, headers: { "Cache-Control": "no-store" } });
const host = (o: string) => { try { return new URL(o).host; } catch { return ""; } };

/**
 * POST /api/track/blog-view (body p=<post id>, sent by components/blog/BlogViewBeacon.tsx).
 * Adds one to the post's total. Aggregate only: no cookie is read or set and nothing about the visitor is stored, so
 * no consent is needed. Same exclusions as project views: cross-site, prefetch, crawlers, staff, over 60 a minute per IP.
 */
export async function POST(req: NextRequest) {
  const h = req.headers;
  const reason = viewExclusion({
    method: req.method, ua: h.get("user-agent"), origin: h.get("origin"), fetchSite: h.get("sec-fetch-site"),
    purpose: `${h.get("sec-purpose") ?? ""} ${h.get("purpose") ?? ""}`.trim() || null,
    allowedHosts: [h.get("host") ?? "", h.get("x-forwarded-host")?.split(",")[0]?.trim() ?? "", host(siteOrigin())],
  });
  if (reason) return done(false, reason);
  const limited = await limitOrNull("track-view", 60, 60_000);
  if (limited) return limited;
  try {
    const parsed = body.safeParse(Object.fromEntries(new URLSearchParams((await req.text()).slice(0, 200))));
    if (!parsed.success) return done(false, "invalid");
    const user = await getCurrentUser();
    if (user && hasRole(user, "agent")) return done(false, "staff");
    return (await countPostView(parsed.data.p)) ? done(true) : done(false, "unknown_post");
  } catch (e) {
    console.error("[blog-views] record", e);
    return done(false, "error");
  }
}
