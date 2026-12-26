import { randomBytes } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { gate, isExemptPath } from "@/lib/security/gate";
import { CLIENT_IP_HEADER, resolveClientIp, signClientIp, warnTrustedProxyOnce } from "@/lib/security/ip";
import { SESSION_COOKIE_NAME, SESSION_MARKER_HEADER, sessionMarker, validateSession } from "@/lib/security/session";
import { deviceTokenLookup } from "@/lib/offline/device-lookup";

// Startup check: warns once per process when TRUSTED_PROXY is missing in production or has invalid entries.
warnTrustedProxyOnce();

/**
 * Next.js 16 Proxy (formerly middleware), Node.js runtime (the default for proxy.ts; `runtime` must not be set).
 * Global security gate: block/allow list, per-IP rate limits, crawler verification and risk signals
 * (lib/security/gate.ts). Rate limits, crawler checks and auto-blocking apply only to visitors who are not signed in
 * (owner decision 2026-11-24): a `vp_session` cookie is validated against the sessions table (lib/security/session.ts,
 * cached 60 s, budgeted per IP), so a forged cookie gets no exemption. The block list and thresholds are in-memory
 * copies refreshed in the background, and events are written in batches. Any failure passes the request (fail-open).
 *
 * It also forwards request headers to the app (client-supplied values are always removed first):
 *  - x-vp-client-ip: the resolved client address, HMAC-signed with a per-process key (lib/security/ip.ts), read by
 *    clientIpFromHeaders();
 *  - x-vp-session: present only for a validated session, HMAC-bound to the request id (hasSessionMarker());
 *  - x-vp-request-id: correlation id for security_events (also returned as X-Request-Id).
 *
 * Authorisation is NOT done here: every page, route handler and server action checks the session itself.
 */
export async function proxy(request: NextRequest) {
  const requestId = randomBytes(8).toString("hex");
  const headers = new Headers(request.headers);
  headers.delete(CLIENT_IP_HEADER);
  headers.delete(SESSION_MARKER_HEADER);
  headers.set("x-vp-request-id", requestId);
  try {
    const pathname = request.nextUrl.pathname;
    const resolved = resolveClientIp(headers);
    const token = request.cookies.get(SESSION_COOKIE_NAME)?.value;
    let validatedSession = !!token && !isExemptPath(pathname) && (await validateSession(token, resolved.ip)).valid;
    // Offline staff app: a valid device token (Bearer) on /api/offline/* counts as signed in, like a session cookie,
    // so syncs and photo uploads are not throttled as anonymous traffic (docs/OFFLINE_SYNC_API.md).
    const deviceToken = !validatedSession && pathname.startsWith("/api/offline/") ? /^Bearer\s+(vpo_[A-Za-z0-9_-]{32,80})$/.exec(request.headers.get("authorization") ?? "")?.[1] : undefined;
    if (deviceToken) validatedSession = (await validateSession(deviceToken, resolved.ip, { lookup: deviceTokenLookup })).valid;
    if (validatedSession) headers.set(SESSION_MARKER_HEADER, sessionMarker(requestId));
    const d = gate({ method: request.method.toUpperCase(), pathname, headers, validatedSession, resolved });
    headers.set(CLIENT_IP_HEADER, signClientIp(d.ip));
    const isApi = d.category === "api";
    if (d.action === "block") {
      const init = { status: 403, headers: { "X-Request-Id": requestId, "Cache-Control": "no-store" } };
      return isApi
        ? NextResponse.json({ error: "Access denied" }, init)
        : new NextResponse(
            `Access denied. If you think this is a mistake, contact us and quote reference ${requestId}. ` +
              "Automatic blocks end by themselves after a short time; signed-in customers are not affected.",
            { ...init, headers: { ...init.headers, "Content-Type": "text/plain; charset=utf-8" } },
          );
    }
    if (d.action === "limit") {
      const init = { status: 429, headers: { "Retry-After": String(d.retryAfterS ?? 60), "X-Request-Id": requestId, "Cache-Control": "no-store" } };
      return isApi
        ? NextResponse.json({ error: "Too many requests" }, init)
        : new NextResponse("Too many requests. Please wait a moment and try again.", {
            ...init,
            headers: { ...init.headers, "Content-Type": "text/plain; charset=utf-8" },
          });
    }
  } catch {
    // fail-open: no signed IP header, so the app falls back to resolveClientIp()
  }
  const res = NextResponse.next({ request: { headers } });
  res.headers.set("X-Request-Id", requestId);
  // Same as next.config.ts (C11), repeated here so a statically rendered /login cannot come back cacheable.
  if (/^\/(admin|account|login)(\/|$)/.test(request.nextUrl.pathname)) {
    res.headers.set("Cache-Control", "no-store, max-age=0");
    res.headers.set("X-Robots-Tag", "noindex, nofollow");
  }
  return res;
}

export const config = {
  matcher: [
    /*
     * Everything except static assets and crawler files (contract C6): every Next.js internal path (/_next/static,
     * /_next/image, dev HMR, the dev error overlay),
     * public uploads, brand assets, the MapLibre worker (/vendor), favicons, robots.txt, sitemap.xml and llms.txt.
     * gate.ts re-checks the same list, so a path that slips through is still exempt.
     */
    "/((?!_next/|__nextjs|uploads/|brand/|vendor/|favicon\\.ico|icon\\.png|apple-icon\\.png|robots\\.txt|sitemap\\.xml|llms\\.txt).*)",
  ],
};
