/**
 * Project page-view tracking: pure rules (no DB, no Next.js), unit-tested in view-filter.test.ts.
 *
 * A view is counted only for a real visitor's page load of /projects/[slug]: the page sends one beacon from the
 * browser after it has rendered (so server prefetches, cached HTML and RSC prefetches never count), and the beacon
 * route rejects anything below. Staff (agent and above) are excluded in the route itself (it needs the session).
 *
 * Privacy: no IP address or User-Agent is stored. A visitor is identified for one day only by
 * visitorHash(secret, day, key) where key is the random first-party cookie, or the signed-in user id when the browser
 * keeps no cookie (visitorKey below); the hash table (project_view_seen) keeps only today's rows and is pruned; the
 * aggregate (project_view_daily) holds counts only. Visitors sending Do Not Track or Global Privacy Control are counted
 * as an anonymous page view only (privacyOptOut below).
 */
import { createHmac } from "node:crypto";
import { claimedCrawler } from "../security/crawler";
import { isAutomationUa } from "../security/risk";

/** Crawlers, link unfurlers, monitors and headless tools (in addition to security/risk.ts AUTOMATION_UA). */
const BOT_UA =
  /(bot\/|\bbot\b|\+https?:\/\/|crawl|spider|slurp|mediapartners|facebookexternalhit|facebot|embedly|quora link preview|outbrain|pinterest\/|vkshare|w3c_validator|whatsapp\/|telegrambot|discordbot|slackbot|skypeuripreview|linkedinbot|redditbot|applebot|yandex|baiduspider|duckduckbot|petalbot|semrush|ahrefs|mj12bot|dotbot|bytespider|gptbot|chatgpt-user|claudebot|claude-web|anthropic-ai|perplexitybot|ccbot|google-extended|amazonbot|lighthouse|pagespeed|gtmetrix|pingdom|uptimerobot|statuscake|site24x7|newrelicpinger|datadog|headless|prerender|preview|validator|uptime|feedfetcher|^mozilla\/5\.0$)/i;

/** True for crawler, preview, monitoring and automation User-Agents (and a missing or implausibly short one). */
export function isBotUserAgent(ua: string | null | undefined): boolean {
  const s = (ua ?? "").trim();
  if (s.length < 20) return true;
  if (claimedCrawler(s)) return true; // Googlebot/Bingbot claims, verified or not: never a visitor
  if (isAutomationUa(s)) return true;
  return BOT_UA.test(s);
}

export type ViewRequestInfo = {
  method: string;
  ua: string | null;
  /** Origin header (sendBeacon and fetch POST send it). */
  origin: string | null;
  /** Sec-Fetch-Site (modern browsers). */
  fetchSite: string | null;
  /** Sec-Purpose / Purpose (prefetch, prerender). */
  purpose: string | null;
  /** Hosts this site is served on (request Host, X-Forwarded-Host, the configured site origin). */
  allowedHosts: readonly string[];
};

export type Exclusion = "method" | "cross_site" | "prefetch" | "bot";

/** Why a beacon request must not be counted, or null when it may be (subject to the staff and rate-limit checks). */
export function viewExclusion(r: ViewRequestInfo): Exclusion | null {
  if (r.method.toUpperCase() !== "POST") return "method";
  // CSRF-safe: only same-origin beacons. A request with neither header (old clients, scripts) is not counted.
  if (r.fetchSite && r.fetchSite !== "same-origin") return "cross_site";
  if (r.origin) {
    let host: string;
    try {
      host = new URL(r.origin).host.toLowerCase();
    } catch {
      return "cross_site";
    }
    if (!r.allowedHosts.some((h) => h && h.toLowerCase() === host)) return "cross_site";
  } else if (!r.fetchSite) {
    return "cross_site";
  }
  if ((r.purpose ?? "").toLowerCase().match(/prefetch|prerender/)) return "prefetch";
  if (isBotUserAgent(r.ua)) return "bot";
  return null;
}

/** Visitor cookie value: 22 base64url characters (16 random bytes). */
export const VISITOR_COOKIE = "vp_vid";
export function isVisitorId(v: string | null | undefined): v is string {
  return typeof v === "string" && /^[A-Za-z0-9_-]{22}$/.test(v);
}

/**
 * The per-day uniqueness key of a visitor. The browser cookie wins whenever present, because it survives signing in:
 * a visitor who browses signed out and then signs in the same day keeps one key (one unique visitor). The user id is
 * used only when the browser keeps no cookie (cookies blocked/cleared), so a cookie-less signed-in visitor is still
 * de-duplicated. Two devices of one user are two visitors (acceptable). Null: nothing to identify the visitor by.
 */
export function visitorKey(cookieVid: string | null | undefined, userId: number | null | undefined): string | null {
  if (isVisitorId(cookieVid)) return `c:${cookieVid}`;
  if (userId != null && Number.isSafeInteger(userId) && userId > 0) return `u:${userId}`;
  return null;
}

/** Seen-set key marking that the browser/visitor `key` has already been seen signed in today. */
export const signedInMarkerKey = (key: string) => `${key}|signed-in`;

/**
 * What one counted view adds to today's row, from the outcome of the seen-set INSERT IGNOREs (true = newly inserted):
 *  - keyNew:    the visitor key (visitorKey()) was new today;
 *  - userNew:   signed in only: the "u:<id>" alias was new today (same as keyNew when the key is the user key). It
 *               links the user's cookie-less first beacon to the cookie they get from it, and their devices;
 *  - markerNew: signed in only: signedInMarkerKey(key) was new today (inserted on every signed-in view).
 * unique: a new browser key, and when signed in also a user not yet seen today (so anonymous → sign-in, and a first
 * cookie-less beacon followed by cookie beacons, count once). signedIn: the first signed-in view of this user today,
 * on a key never before seen signed in. Each signedIn +1 belongs to a distinct key that itself added unique +1 (as
 * an anonymous view earlier or now), so signed_in_visitors <= unique_visitors always holds, even when two accounts
 * share one browser.
 */
export function viewIncrements(r: { keyNew: boolean; signedIn: boolean; userNew?: boolean; markerNew?: boolean }): { unique: 0 | 1; signedIn: 0 | 1 } {
  if (!r.signedIn) return { unique: r.keyNew ? 1 : 0, signedIn: 0 };
  return { unique: r.keyNew && r.userNew ? 1 : 0, signedIn: r.userNew && r.markerNew ? 1 : 0 };
}

export type PrivacySignals = {
  /** DNT request header. */
  dnt: string | null;
  /** Sec-GPC request header. */
  gpc: string | null;
  /** The page's own report of navigator.globalPrivacyControl / navigator.doNotTrack (beacon body `np=1`). */
  client?: string | null;
};

/**
 * True when the visitor asked not to be tracked: `DNT: 1`, `Sec-GPC: 1`, or the beacon reports
 * navigator.globalPrivacyControl === true / navigator.doNotTrack === "1" (some browsers expose the signal to scripts
 * without sending the header on a beacon).
 *
 * Such a visit still adds 1 to the day's `views`: that is a first-party, aggregate counter with no identifier, no
 * cookie and nothing stored about the visitor, so it is neither a "sale/share" of personal data (GPC) nor tracking
 * of the person (DNT). What is skipped is everything per-visitor: the vp_vid cookie is neither read nor set, and no
 * hash is written to the seen-set, so the visit never adds to unique_visitors or signed_in_visitors.
 */
export function privacyOptOut(s: PrivacySignals): boolean {
  return s.dnt?.trim() === "1" || s.gpc?.trim() === "1" || s.client?.trim() === "1";
}

/**
 * 16-byte daily hash of a visitor: HMAC-SHA256(secret, day|key) truncated. The day is part of the input, so the same
 * visitor gets an unrelated hash tomorrow and hashes cannot be joined across days.
 */
export function visitorHash(secret: string, day: string, key: string): Buffer {
  return createHmac("sha256", secret).update(`project-view|${day}|${key}`).digest().subarray(0, 16);
}

/* ---------- Aggregation for the admin section ---------- */

export type DailyRow = { day: string; views: number; unique_visitors: number; signed_in_visitors: number };
export type DayPoint = { day: string; views: number; unique: number; signedIn: number };

const DAY_MS = 86_400_000;
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

/** The `days` calendar days ending with `today` (inclusive), zero-filled from `rows`. Oldest first. */
export function dailySeries(rows: readonly DailyRow[], today: string, days: number): DayPoint[] {
  const by = new Map(rows.map((r) => [String(r.day).slice(0, 10), r]));
  const out: DayPoint[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const day = addDays(today, -i);
    const r = by.get(day);
    out.push({ day, views: Number(r?.views ?? 0), unique: Number(r?.unique_visitors ?? 0), signedIn: Number(r?.signed_in_visitors ?? 0) });
  }
  return out;
}

/** Sums of the last 7, 30 and 90 days (ending today). Unique visitors are summed per day (a daily-unique count). */
export function windowTotals(rows: readonly DailyRow[], today: string): Record<7 | 30 | 90, { views: number; unique: number; signedIn: number }> {
  const series = dailySeries(rows, today, 90);
  const sum = (n: number) => series.slice(-n).reduce((a, p) => ({ views: a.views + p.views, unique: a.unique + p.unique, signedIn: a.signedIn + p.signedIn }), { views: 0, unique: 0, signedIn: 0 });
  return { 7: sum(7), 30: sum(30), 90: sum(90) };
}

/** Groups a daily series into consecutive 7-day buckets ending on the last day (oldest first; the first may be shorter). */
export function weeklySeries(series: readonly DayPoint[]): (DayPoint & { from: string })[] {
  const out: (DayPoint & { from: string })[] = [];
  for (let end = series.length; end > 0; end -= 7) {
    const chunk = series.slice(Math.max(0, end - 7), end);
    out.unshift({
      from: chunk[0].day, day: chunk[chunk.length - 1].day,
      views: chunk.reduce((a, p) => a + p.views, 0), unique: chunk.reduce((a, p) => a + p.unique, 0), signedIn: chunk.reduce((a, p) => a + p.signedIn, 0),
    });
  }
  return out;
}

/** UTC datetime (MySQL string) of 00:00 IST on the first day of the IST month containing `now`. */
export function istMonthStartUtc(now: Date = new Date()): string {
  const ist = new Date(now.getTime() + 330 * 60_000);
  const startIst = Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), 1);
  return new Date(startIst - 330 * 60_000).toISOString().slice(0, 19).replace("T", " ");
}
