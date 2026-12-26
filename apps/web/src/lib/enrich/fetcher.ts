/**
 * Polite fetcher for official developer websites (docs/DATA_SOURCES_POLICY.md, docs/ENRICHMENT.md).
 *
 *  - Generic User-Agent; robots.txt is fetched first and honoured for every URL (and every redirect hop).
 *  - At least 5 s between requests to the same host (more if robots.txt sets a longer Crawl-delay).
 *  - Per-request timeout, a maximum response size, HTML only (XML only for sitemaps).
 *  - Same-site links only, a small page cap, and only paths that look like project pages.
 *  - No cookies, no logins, no forms, no CAPTCHA handling: a blocked page is simply skipped.
 *
 * Network access is injectable (`fetchImpl`, `sleep`, `now`) so the crawler can be tested offline.
 */
import { allowAll, disallowAll, isAllowed, parseRobots, type RobotsPolicy } from "./robots";
import { publicOnlyFetch, type HostLookup } from "../net/ssrf";

export { isAllowed, parseRobots, type RobotsPolicy } from "./robots";

export const USER_AGENT = "MMR-Property-Map/0.1 (open-data research)";
export const MIN_HOST_DELAY_MS = 5_000;
export const MAX_CRAWL_DELAY_MS = 60_000; // a site asking for more than 60 s between pages is skipped
export const DEFAULT_TIMEOUT_MS = 15_000;
export const MAX_PAGE_BYTES = 2 * 1024 * 1024;
export const DEFAULT_MAX_PAGES = 30;

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export type FetcherDeps = {
  fetchImpl?: FetchLike;
  /**
   * DNS lookup for the SSRF guard. Without an injected `fetchImpl` the real network is used and every request
   * (each redirect hop included) is guarded with the system resolver. An injected `fetchImpl` is a test double or an
   * already-guarded fetch (AssetFetcher) and is used as is, unless `lookup` is also given.
   */
  lookup?: HostLookup;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
};

const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Host without a leading "www.", lower-case. Used as the "same site" key. */
export function siteHost(url: string | URL): string {
  const u = typeof url === "string" ? new URL(url) : url;
  return u.hostname.toLowerCase().replace(/^www\./, "");
}

export function sameSite(a: string | URL, b: string | URL): boolean {
  try {
    return siteHost(a) === siteHost(b);
  } catch {
    return false;
  }
}

/** Normalise a crawlable URL: http(s) only, no fragment, no query string (avoids crawler traps). */
export function canonicalUrl(href: string, base?: string): string | null {
  try {
    const u = new URL(href, base);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    if (u.username || u.password) return null;
    u.hash = "";
    u.search = "";
    if (u.pathname.length > 300) return null;
    return u.toString();
  } catch {
    return null;
  }
}

const SKIP_EXT = /\.(?:pdf|jpe?g|png|gif|webp|svg|ico|bmp|tiff?|mp4|webm|mov|avi|mp3|wav|zip|rar|7z|gz|docx?|xlsx?|pptx?|css|js|json|xml|txt|woff2?|ttf|eot)$/i;
const PROJECT_WORDS =
  /(?:^|[/_-])(?:projects?|our-projects|residential|residences?|property|properties|homes?|apartments?|flats?|townships?|ongoing|upcoming|new-launch(?:es)?|launches|real-estate|living|mumbai|thane|navi-mumbai|panvel|kalyan|dombivli|borivali|andheri|worli|powai|goregaon|malad|kandivali|mulund|bhiwandi|vasai|virar|palghar|kharghar|ulwe|taloja|chembur|wadala|byculla|bandra|khar|santacruz|vikhroli|ghatkopar|bhandup|dahisar|mira-road|bhayandar|ambernath|badlapur|karjat|khopoli|alibag|pen|neral|kanjurmarg|sion|parel|lower-parel|prabhadevi|dadar|juhu|versova|jogeshwari|kurla|airoli|ghansoli|vashi|nerul|belapur|seawoods|kamothe|kalamboli|dronagiri)(?:$|[/_.-])/i;
const NON_PROJECT_WORDS =
  /(?:^|[/_-])(?:blogs?|news|media|press|careers?|jobs|contact(?:-us)?|investors?|investor-relations|csr|privacy(?:-policy)?|terms|disclaimer|cookie|login|signin|sign-in|register|account|cart|checkout|wp-admin|wp-json|wp-content|feed|tag|category|author|search|nri|faqs?|sitemap|events?|awards?|gallery|videos?|downloads?|brochures?|emi|calculator|loan|referral|refer|careers|about(?:-us)?|leadership|team|board|policies|grievance|vendor|tender)(?:$|[/_.-])/i;

/** Only paths that look like project pages (the start page is always allowed as the seed). */
export function looksLikeProjectPath(pathname: string): boolean {
  const p = pathname.toLowerCase();
  if (p === "/" || p === "") return false;
  if (SKIP_EXT.test(p)) return false;
  if (NON_PROJECT_WORDS.test(p)) return false;
  return PROJECT_WORDS.test(p);
}

/** `href` values of <a> tags, resolved against the page URL, same-site and canonicalised. */
export function extractLinks(html: string, pageUrl: string): string[] {
  const out = new Set<string>();
  const re = /<a\b[^>]*?\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    const href = (m[1] ?? m[2] ?? m[3] ?? "").replace(/&amp;/g, "&").trim();
    if (!href || href.startsWith("#") || /^(?:mailto|tel|javascript|whatsapp|sms):/i.test(href)) continue;
    const u = canonicalUrl(href, pageUrl);
    if (u && sameSite(u, pageUrl)) out.add(u);
  }
  return [...out];
}

/** `<loc>` URLs of a sitemap (or sitemap index). */
export function extractSitemapLocs(xml: string): string[] {
  const out: string[] = [];
  const re = /<loc>\s*([^<\s]+)\s*<\/loc>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml))) out.push(m[1].replace(/&amp;/g, "&"));
  return out;
}

export type FetchResult =
  | { ok: true; url: string; finalUrl: string; status: number; contentType: string; body: string }
  | { ok: false; url: string; status: number | null; reason: string };

/**
 * Per-host politeness: serialises requests per host and waits at least `delayMs` between them.
 */
export class HostThrottle {
  private lastAt = new Map<string, number>();
  constructor(private deps: Required<Pick<FetcherDeps, "sleep" | "now">>) {}
  /** `delayMs` is evaluated at each call, so a Crawl-delay learnt from robots.txt applies to the very next request. */
  async wait(host: string, delayMs: number) {
    const now = this.deps.now();
    const last = this.lastAt.get(host);
    const start = last == null ? now : Math.max(now, last + delayMs);
    this.lastAt.set(host, start);
    if (start > now) await this.deps.sleep(start - now);
  }
}

async function readCapped(res: Response, maxBytes: number): Promise<string | null> {
  const len = Number(res.headers.get("content-length") ?? NaN);
  if (Number.isFinite(len) && len > maxBytes) {
    await res.body?.cancel().catch(() => {});
    return null;
  }
  if (!res.body) return await res.text();
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const buf = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    buf.set(c, off);
    off += c.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(buf);
}

export type RobotsCheck = {
  origin: string;
  status: number | null;
  /** Whether the start URL may be fetched. */
  allowed: boolean;
  policy: RobotsPolicy;
  crawlDelaySec: number | null;
  note: string;
};

/**
 * A polite fetcher bound to one site. Create one per crawl.
 */
export class PoliteFetcher {
  private fetchImpl: FetchLike;
  private throttle: HostThrottle;
  private robots = new Map<string, RobotsCheck>();
  readonly timeoutMs: number;
  readonly maxBytes: number;
  requests = 0;

  constructor(deps: FetcherDeps = {}, opts: { timeoutMs?: number; maxBytes?: number } = {}) {
    // SSRF: never fetch private/loopback/link-local addresses (developer site URLs come from data, not code).
    this.fetchImpl = !deps.fetchImpl ? publicOnlyFetch() : deps.lookup ? publicOnlyFetch(deps.fetchImpl, deps.lookup) : deps.fetchImpl;
    this.throttle = new HostThrottle({ sleep: deps.sleep ?? realSleep, now: deps.now ?? Date.now });
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxBytes = opts.maxBytes ?? MAX_PAGE_BYTES;
  }

  private delayFor(host: string): number {
    const r = this.robots.get(host);
    const crawl = r?.crawlDelaySec != null ? r.crawlDelaySec * 1000 : 0;
    return Math.max(MIN_HOST_DELAY_MS, crawl);
  }

  /** One throttled GET with timeout, no redirect following (the caller checks each hop). */
  private async rawGet(url: string, accept: string): Promise<Response> {
    const host = new URL(url).host.toLowerCase();
    await this.throttle.wait(host, this.delayFor(host));
    this.requests++;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), this.timeoutMs);
    try {
      return await this.fetchImpl(url, {
        method: "GET",
        redirect: "manual",
        signal: ctrl.signal,
        headers: { "User-Agent": USER_AGENT, Accept: accept, "Accept-Language": "en-IN,en;q=0.8" },
      });
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Fetch and parse robots.txt for the URL's origin (cached per host).
   *  2xx → parsed rules · 404/410 and other 4xx (except 401/403) → everything allowed
   *  401/403, 429, 5xx, network error, redirect off-site → nothing allowed (conservative)
   */
  async checkRobots(startUrl: string): Promise<RobotsCheck> {
    const u = new URL(startUrl);
    const host = u.host.toLowerCase();
    const cached = this.robots.get(host);
    if (cached) return cached;
    const origin = `${u.protocol}//${u.host}`;
    let status: number | null = null;
    let policy: RobotsPolicy;
    let note: string;
    try {
      let url = `${origin}/robots.txt`;
      let res = await this.rawGet(url, "text/plain,*/*;q=0.5");
      for (let hop = 0; hop < 3 && res.status >= 300 && res.status < 400; hop++) {
        const loc = res.headers.get("location");
        await res.body?.cancel().catch(() => {});
        const next = loc ? canonicalRobotsUrl(loc, url) : null;
        if (!next || !sameSite(next, origin)) throw new Error(`robots.txt redirects off-site (${loc ?? "no location"})`);
        url = next;
        res = await this.rawGet(url, "text/plain,*/*;q=0.5");
      }
      status = res.status;
      if (res.status >= 200 && res.status < 300) {
        const text = (await readCapped(res, 512 * 1024)) ?? "";
        policy = parseRobots(text, USER_AGENT);
        note = `robots.txt ${res.status}; ${policy.rules.length} rule(s) for ${policy.matchedAgent === "token" ? "our user-agent" : policy.matchedAgent === "*" ? "User-agent: *" : "no matching group"}`;
      } else if (res.status === 401 || res.status === 403 || res.status === 429 || res.status >= 500) {
        await res.body?.cancel().catch(() => {});
        policy = disallowAll();
        note = `robots.txt answered ${res.status}: treated as "disallow all"`;
      } else if (res.status >= 400) {
        await res.body?.cancel().catch(() => {});
        policy = allowAll();
        note = `robots.txt not found (${res.status}): no restrictions`;
      } else {
        await res.body?.cancel().catch(() => {});
        policy = disallowAll();
        note = `robots.txt answered ${res.status}: treated as "disallow all"`;
      }
    } catch (e) {
      policy = disallowAll();
      note = `robots.txt unreachable (${e instanceof Error ? e.message : String(e)}): treated as "disallow all"`;
    }
    let allowed = isAllowed(policy, u.pathname + u.search);
    if (policy.crawlDelaySec != null && policy.crawlDelaySec * 1000 > MAX_CRAWL_DELAY_MS) {
      allowed = false;
      note += `; Crawl-delay ${policy.crawlDelaySec}s exceeds our ${MAX_CRAWL_DELAY_MS / 1000}s limit, so the site is skipped`;
    }
    const check: RobotsCheck = { origin, status, allowed, policy, crawlDelaySec: policy.crawlDelaySec, note };
    this.robots.set(host, check);
    return check;
  }

  /** May this URL be fetched under its host's robots.txt? */
  async allowed(url: string): Promise<boolean> {
    const r = await this.checkRobots(url);
    if (r.crawlDelaySec != null && r.crawlDelaySec * 1000 > MAX_CRAWL_DELAY_MS) return false;
    const u = new URL(url);
    return isAllowed(r.policy, u.pathname + u.search);
  }

  /**
   * GET an HTML page (or XML for sitemaps) under robots.txt, following at most 3 same-site redirects,
   * each hop checked against robots.txt.
   */
  async get(url: string, kind: "html" | "xml" = "html"): Promise<FetchResult> {
    let current = url;
    try {
      for (let hop = 0; hop <= 3; hop++) {
        if (!(await this.allowed(current))) return { ok: false, url, status: null, reason: `disallowed by robots.txt: ${current}` };
        const res = await this.rawGet(current, kind === "html" ? "text/html,application/xhtml+xml;q=0.9" : "application/xml,text/xml;q=0.9");
        if (res.status >= 300 && res.status < 400) {
          const loc = res.headers.get("location");
          await res.body?.cancel().catch(() => {});
          const next = loc ? canonicalUrl(loc, current) : null;
          if (!next || !sameSite(next, url)) return { ok: false, url, status: res.status, reason: `redirect off-site or invalid (${loc ?? "none"})` };
          current = next;
          continue;
        }
        if (res.status < 200 || res.status >= 300) {
          await res.body?.cancel().catch(() => {});
          return { ok: false, url, status: res.status, reason: `HTTP ${res.status}` };
        }
        const ct = (res.headers.get("content-type") ?? "").toLowerCase();
        const okType = kind === "html" ? /text\/html|application\/xhtml\+xml/.test(ct) : /xml/.test(ct);
        if (!okType) {
          await res.body?.cancel().catch(() => {});
          return { ok: false, url, status: res.status, reason: `not ${kind.toUpperCase()} (${ct || "no content-type"})` };
        }
        const body = await readCapped(res, this.maxBytes);
        if (body == null) return { ok: false, url, status: res.status, reason: `larger than ${Math.round(this.maxBytes / 1024)} KB` };
        return { ok: true, url, finalUrl: current, status: res.status, contentType: ct, body };
      }
      return { ok: false, url, status: null, reason: "too many redirects" };
    } catch (e) {
      const msg = e instanceof Error ? (e.name === "AbortError" ? `timed out after ${this.timeoutMs / 1000}s` : e.message) : String(e);
      return { ok: false, url, status: null, reason: msg };
    }
  }
}

function canonicalRobotsUrl(loc: string, base: string): string | null {
  try {
    const u = new URL(loc, base);
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : null;
  } catch {
    return null;
  }
}

export type CrawlPage = { url: string; finalUrl: string; html: string };
export type CrawlReport = {
  startUrl: string;
  robots: { allowed: boolean; note: string; crawlDelaySec: number | null };
  pagesFetched: number;
  requests: number;
  skipped: { url: string; reason: string }[];
  stoppedBy: "done" | "max_pages" | "time_budget" | "robots";
};

/**
 * Bounded breadth-first crawl of one official site. Seeds: the start page, plus project-looking URLs from
 * at most 3 sitemap documents listed in robots.txt. Calls `onPage` for every HTML page fetched.
 */
export async function crawlSite(
  startUrl: string,
  onPage: (p: CrawlPage) => Promise<void> | void,
  opts: { maxPages?: number; timeBudgetMs?: number; useSitemaps?: boolean } = {},
  deps: FetcherDeps = {},
): Promise<CrawlReport> {
  const maxPages = Math.min(opts.maxPages ?? DEFAULT_MAX_PAGES, DEFAULT_MAX_PAGES);
  const now = deps.now ?? Date.now;
  const deadline = now() + (opts.timeBudgetMs ?? 10 * 60_000);
  const fetcher = new PoliteFetcher(deps);
  const start = canonicalUrl(startUrl);
  if (!start) throw new Error("Invalid start URL");
  const robots = await fetcher.checkRobots(start);
  const report: CrawlReport = {
    startUrl: start,
    robots: { allowed: robots.allowed, note: robots.note, crawlDelaySec: robots.crawlDelaySec },
    pagesFetched: 0,
    requests: 0,
    skipped: [],
    stoppedBy: "done",
  };
  if (!robots.allowed) {
    report.stoppedBy = "robots";
    report.requests = fetcher.requests;
    return report;
  }

  const queue: string[] = [start];
  const seen = new Set<string>([start]);
  const enqueue = (u: string) => {
    if (seen.has(u) || !sameSite(u, start)) return;
    if (!looksLikeProjectPath(new URL(u).pathname)) return;
    seen.add(u);
    queue.push(u);
  };

  if (opts.useSitemaps !== false) {
    const sitemapQueue = robots.policy.sitemaps.map((s) => canonicalUrl(s)).filter((s): s is string => !!s && sameSite(s, start));
    let docs = 0;
    while (sitemapQueue.length && docs < 3 && now() < deadline) {
      const sm = sitemapQueue.shift()!;
      docs++;
      const r = await fetcher.get(sm, "xml");
      if (!r.ok) {
        report.skipped.push({ url: sm, reason: r.reason });
        continue;
      }
      for (const loc of extractSitemapLocs(r.body)) {
        const c = canonicalUrl(loc);
        if (!c || !sameSite(c, start)) continue;
        if (/\.xml$/i.test(new URL(c).pathname)) sitemapQueue.push(c);
        else enqueue(c);
      }
    }
  }

  while (queue.length) {
    if (report.pagesFetched >= maxPages) {
      report.stoppedBy = "max_pages";
      break;
    }
    if (now() >= deadline) {
      report.stoppedBy = "time_budget";
      break;
    }
    const url = queue.shift()!;
    const r = await fetcher.get(url, "html");
    if (!r.ok) {
      report.skipped.push({ url, reason: r.reason });
      continue;
    }
    report.pagesFetched++;
    seen.add(r.finalUrl);
    await onPage({ url, finalUrl: r.finalUrl, html: r.body });
    for (const link of extractLinks(r.body, r.finalUrl)) enqueue(link);
  }
  report.requests = fetcher.requests;
  return report;
}
