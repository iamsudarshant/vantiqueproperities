import { cookies } from "next/headers";
import { CONSENT_COOKIE, parseConsent } from "@/lib/consent-shared";
import type { NextRequest } from "next/server";
import { z } from "zod";
import { publishedProjectId, recordProjectView } from "@/lib/analytics/project-views";
import { isVisitorId, privacyOptOut, viewExclusion, VISITOR_COOKIE, visitorKey } from "@/lib/analytics/view-filter";
import { getCurrentUser, hasRole } from "@/lib/auth";
import { randomToken } from "@/lib/crypto";
import { limitOrNull } from "@/lib/rate-limit";
import { siteOrigin } from "@/lib/seo/project-jsonld";

export const dynamic = "force-dynamic";

const body = z.object({
  p: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  /** "1" when the page saw navigator.globalPrivacyControl / navigator.doNotTrack (ViewBeacon.tsx). */
  np: z.string().max(4).optional(),
});

const done = (counted: boolean, reason?: string) =>
  Response.json({ counted, ...(reason ? { reason } : {}) }, { status: 200, headers: { "Cache-Control": "no-store" } });

/**
 * POST /api/track/project-view  (body: p=<project id>, sent by components/project/ViewBeacon.tsx with sendBeacon)
 *
 * Counts one view of a published project page for a real visitor. Not counted: cross-site or header-less requests
 * (CSRF), prefetch/prerender, crawlers / previews / automation User-Agents (view-filter.ts, including Googlebot and
 * Bingbot whether verified or not), staff (agent and above), unpublished projects, and anything over 60 beacons a
 * minute per IP (shared route limiter). Always answers 200 {counted} so the beacon never retries; never throws.
 *
 * Unique visitors: the random first-party cookie (vp_vid, 16 random bytes, no personal data) is the visitor key
 * whenever the browser sends it, signed in or not, so signing in mid-visit does not make a second visitor; it is set
 * for signed-in customers too. Without the cookie a signed-in customer is keyed by user id. Keys are hashed per day
 * (lib/analytics/view-filter.ts visitorHash, viewIncrements); no IP address or User-Agent is stored.
 *
 * Do Not Track / Global Privacy Control (`DNT: 1`, `Sec-GPC: 1`, or body np=1 from the page): the view is still
 * added to the day's aggregate `views` count (no identifier, nothing about the visitor is stored), but the vp_vid
 * cookie is neither read nor set and no per-visitor hash is written, so the visit never counts as a unique or
 * signed-in visitor. See view-filter.ts privacyOptOut for why an aggregate-only count is compatible with both signals.
 */
export async function POST(req: NextRequest) {
  const h = req.headers;
  const reason = viewExclusion({
    method: req.method,
    ua: h.get("user-agent"),
    origin: h.get("origin"),
    fetchSite: h.get("sec-fetch-site"),
    purpose: `${h.get("sec-purpose") ?? ""} ${h.get("purpose") ?? ""}`.trim() || null,
    allowedHosts: [h.get("host") ?? "", h.get("x-forwarded-host")?.split(",")[0]?.trim() ?? "", hostOf(siteOrigin())],
  });
  if (reason) return done(false, reason);
  const limited = await limitOrNull("track-view", 60, 60_000);
  if (limited) return limited;

  let raw = "";
  try {
    raw = (await req.text()).slice(0, 200);
  } catch {
    return done(false, "invalid");
  }
  const parsed = body.safeParse(Object.fromEntries(new URLSearchParams(raw)));
  if (!parsed.success) return done(false, "invalid");

  try {
    const user = await getCurrentUser();
    if (user && hasRole(user, "agent")) return done(false, "staff");
    const projectId = await publishedProjectId(parsed.data.p);
    if (!projectId) return done(false, "unknown_project");

    const jar = await cookies();
    // Cookie consent (lib/consent-shared): without analytics consent the visit is counted like DNT / GPC, in the
    // aggregate only, and an existing visitor cookie is removed.
    const analyticsOk = parseConsent(jar.get(CONSENT_COOKIE)?.value)?.analytics === true;
    const optOut = !analyticsOk || privacyOptOut({ dnt: h.get("dnt"), gpc: h.get("sec-gpc"), client: parsed.data.np });
    if (!analyticsOk && jar.get(VISITOR_COOKIE)) jar.delete(VISITOR_COOKIE);
    let key: string | null = null; // null: aggregate-only view (DNT / GPC / no analytics consent)
    if (!optOut) {
      const sent = jar.get(VISITOR_COOKIE)?.value;
      // The cookie sent with this request wins (it survives sign-in); a signed-in customer without one is keyed by
      // user id (cookies blocked, or the first beacon before the cookie below is stored).
      key = visitorKey(sent, user?.id);
      if (!isVisitorId(sent)) {
        const vid = randomToken(16);
        jar.set(VISITOR_COOKIE, vid, {
          httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production" && siteOrigin().startsWith("https:"),
          path: "/", maxAge: 365 * 24 * 3600,
        });
        key ??= `c:${vid}`; // anonymous first visit
      }
    }
    const r = await recordProjectView(projectId, key, user?.id ?? null);
    return done(true, optOut ? "aggregate" : r.unique ? "unique" : "repeat");
  } catch (e) {
    console.error("[views] record", e);
    return done(false, "error");
  }
}

function hostOf(origin: string): string {
  try {
    return new URL(origin).host;
  } catch {
    return "";
  }
}
