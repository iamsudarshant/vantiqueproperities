import { blocklistDecision } from "./blocklist";
import { claimedCrawler, crawlerStatus, type Resolver } from "./crawler";
import { noteSignal } from "./enforce";
import { logSecurityEvent } from "./events";
import { resolveClientIp, trustedProxies, type ResolvedIp } from "./ip";
import { scaled, sharedLimiter, type LimitPolicy, type SlidingWindowLimiter } from "./limiter";
import { consumeVisitor } from "./visitor-limit";
import { isAutomationUa, isProbePath, recordActivity } from "./risk";
import { securitySettings, type SecuritySettings } from "./settings";

/**
 * Global request gate run by src/proxy.ts for every non-static request (contract C6). Pure decision logic over a
 * Headers object, so it is unit-tested without Next.js.
 *
 * Order: exempt path -> resolve IP -> block/allow list -> signed-in exemption -> activity + signals -> crawler
 * verification -> per-IP limits.
 *  - Never limited or blocked: robots.txt, sitemap.xml, llms.txt, /_next/static, /_next/image, /uploads, /brand,
 *    /vendor (MapLibre worker), favicons, /api/health.
 *  - Allowlisted addresses skip every limit; blocked addresses get 403. Manual blocks apply to everyone; an
 *    AUTOMATIC block never stops a validated session, and an auto-blocked address can still open /login so a real
 *    customer on a shared network can sign in (sign-in has its own limits).
 *  - Owner decision 2026-11-24: page/API/post limits, crawler checks and risk scoring apply only to visitors WITHOUT
 *    a validated session (`validatedSession` is set by the proxy after checking `vp_session` against the sessions
 *    table, lib/security/session.ts; a forged or expired cookie counts as anonymous). Route-level limits in the
 *    handlers (sign-in, OTP, MPIN, card ids) still apply to everyone.
 *  - Verified Googlebot/Bingbot get the crawler budget and are never auto-blocked.
 *  - Prefetches weigh 0.2 of a page view.
 * Everything fails open: an internal error passes the request.
 */

export type GateCategory = "exempt" | "page" | "api" | "post";
export type GateInput = {
  method: string;
  pathname: string;
  headers: Headers;
  /** The `vp_session` cookie matched a live session (see session.ts). */
  validatedSession: boolean;
  /** Pre-resolved client address (the proxy resolves it once, before the session check). */
  resolved?: ResolvedIp;
};
export type GateDecision = {
  action: "pass" | "block" | "limit";
  ip: string;
  ipSource: ResolvedIp["source"];
  category: GateCategory;
  retryAfterS?: number;
  reason?: string;
};

const EXEMPT_EXACT = new Set(["/robots.txt", "/sitemap.xml", "/llms.txt", "/favicon.ico", "/icon.png", "/apple-icon.png", "/manifest.webmanifest", "/api/health"]);
const EXEMPT_PREFIX = ["/_next/", "/__nextjs", "/uploads/", "/brand/", "/vendor/"];

export function isExemptPath(pathname: string): boolean {
  return EXEMPT_EXACT.has(pathname) || EXEMPT_PREFIX.some((p) => pathname.startsWith(p)) || /^\/sitemap[\w-]*\.xml$/.test(pathname);
}

/** Sign-in pages stay reachable during an automatic block (never during a manual one). */
export function isSignInPath(pathname: string): boolean {
  return pathname === "/login" || pathname.startsWith("/login/");
}

export function categorize(method: string, pathname: string): GateCategory {
  if (isExemptPath(pathname)) return "exempt";
  if (pathname === "/api" || pathname.startsWith("/api/")) return "api";
  if (method !== "GET" && method !== "HEAD" && method !== "OPTIONS") return "post";
  return "page";
}

/**
 * 0.2 for prefetches and client-side (RSC) fetches of pages, 1 otherwise. Next.js strips its own prefetch headers
 * before the proxy sees them, so this uses the browser's Fetch Metadata: a same-origin `Sec-Fetch-Dest: empty`
 * request for a page path is a router fetch, and `Sec-Purpose`/`Purpose: prefetch` marks speculative loads.
 */
export function requestWeight(category: GateCategory, h: Headers): number {
  if (category !== "page") return 1;
  const purpose = `${h.get("sec-purpose") ?? ""} ${h.get("purpose") ?? ""}`.toLowerCase();
  if (purpose.includes("prefetch")) return 0.2;
  if (h.get("sec-fetch-dest") === "empty" && h.get("sec-fetch-site") === "same-origin") return 0.2;
  return 1;
}

export function policies(s: SecuritySettings): Record<"page" | "api" | "post" | "crawler", LimitPolicy> {
  return {
    page: scaled({ name: "page", limit: s.pagePerMin, windowMs: 60_000, burst: { limit: s.pageBurst10s, windowMs: 10_000 } }),
    api: scaled({ name: "api", limit: s.apiPerMin, windowMs: 60_000 }),
    post: scaled({ name: "post", limit: s.postPerMin, windowMs: 60_000 }),
    crawler: scaled({ name: "crawler", limit: s.crawlerPerMin, windowMs: 60_000 }),
  };
}

let warnedNoXff = false;

export function gate(
  input: GateInput,
  deps: { limiter?: SlidingWindowLimiter; settings?: SecuritySettings; resolver?: Resolver } = {},
): GateDecision {
  const category = categorize(input.method, input.pathname);
  let resolved: ResolvedIp = { ip: "unknown", source: "none", spoofSuspect: false };
  try {
    resolved = input.resolved ?? resolveClientIp(input.headers);
    if (!warnedNoXff && resolved.source === "none" && trustedProxies().length) {
      warnedNoXff = true;
      console.warn("[security] TRUSTED_PROXY is set but requests carry no X-Forwarded-For: every visitor shares one rate-limit bucket.");
    }
    const ip = resolved.ip;
    const out = (action: GateDecision["action"], extra: Partial<GateDecision> = {}): GateDecision => ({ action, ip, ipSource: resolved.source, category, ...extra });
    if (category === "exempt") return out("pass");

    const ua = input.headers.get("user-agent");
    const route = input.pathname.slice(0, 300);
    const requestId = input.headers.get("x-vp-request-id");
    const signedIn = input.validatedSession === true;

    const listed = blocklistDecision(ip);
    if (listed.action === "allow") return out("pass", { reason: "allowlisted" });
    if (listed.action === "block") {
      const auto = listed.entry?.source === "auto";
      if (auto && signedIn) return out("pass", { reason: "signed in (auto block not applied)" });
      if (!(auto && isSignInPath(input.pathname))) {
        logSecurityEvent({ category: "block", severity: "low", event: "block.denied", ip, route, ua, requestId, detail: { block_id: listed.entry?.id, source: listed.entry?.source } });
        return out("block", { reason: "blocked" });
      }
    }

    // Signed-in visitors (validated session, any role) are exempt from the anti-scraping layer.
    if (signedIn) return out("pass", { reason: "signed in" });

    const ctx = { route, ua, requestId, validatedSession: false, ipSource: resolved.source };
    recordActivity(ip, input.pathname, ua, resolved.country ?? null);

    // Signals that do not depend on volume.
    if (isProbePath(input.pathname)) {
      logSecurityEvent({ category: "bot", severity: "low", event: "bot.probe_path", ip, route, ua, requestId });
      noteSignal(ip, { kind: "probe" }, ctx);
    }
    const automationUa = isAutomationUa(ua);
    const missingUa = !ua;
    if (automationUa || missingUa || resolved.spoofSuspect) {
      noteSignal(ip, { kind: "hints", automationUa, missingUa, spoofSuspect: resolved.spoofSuspect }, ctx);
    }

    // Search crawlers: verified ones get their own budget; fake claims are a risk signal.
    const claim = claimedCrawler(ua);
    let verifiedCrawler = false;
    if (claim) {
      const status = crawlerStatus(
        ip,
        claim,
        (st) => {
          if (st === "fake") {
            logSecurityEvent({ category: "bot", severity: "medium", event: "bot.fake_crawler", ip, route, ua, detail: { claim } });
            noteSignal(ip, { kind: "fake_crawler" }, ctx);
          }
        },
        deps.resolver,
      );
      verifiedCrawler = status === "verified";
      // A known fake keeps counting after a block has reset the address's signals.
      if (status === "fake") noteSignal(ip, { kind: "fake_crawler" }, ctx);
    }

    const settings = deps.settings ?? securitySettings();
    const limiter = deps.limiter ?? sharedLimiter();
    const P = policies(settings);
    const weight = requestWeight(category, input.headers);
    let policy: LimitPolicy;
    if (verifiedCrawler) policy = P.crawler;
    else if (category === "page") policy = P.page;
    else policy = category === "api" ? P.api : P.post;

    // Per visitor (address or IPv6 /64, plus browser) with a 10× ceiling for the whole address: rotating IPv6
    // addresses still share one bucket, and many phones behind one carrier-NAT address no longer do (visitor-limit.ts).
    const r = consumeVisitor(limiter, ip, ua, policy, weight);
    if (r.ok) return out("pass", verifiedCrawler ? { reason: "verified crawler" } : {});
    logSecurityEvent({ category: "rate_limit", severity: "low", event: `rate_limit.${policy.name}`, ip, route, ua, requestId, detail: { limit: policy.limit, retry_after_s: r.retryAfterS } });
    noteSignal(ip, { kind: "strike", policy: policy.name }, { ...ctx, verifiedCrawler });
    return out("limit", { retryAfterS: r.retryAfterS, reason: policy.name });
  } catch {
    return { action: "pass", ip: resolved.ip, ipSource: resolved.source, category, reason: "gate error (fail-open)" };
  }
}
