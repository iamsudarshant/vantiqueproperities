/**
 * Polite downloads for assets, built on the enrich fetcher (src/lib/enrich/fetcher.ts, imported, not changed).
 *
 *  - HTML pages go through PoliteFetcher.get() (robots.txt per hop, ≥ 5 s per host, timeout, size cap).
 *  - Image URLs get the SAME rules: robots.txt of the image's host is checked (cached per host) before the
 *    request and on every redirect hop, the same generic User-Agent is sent, and every request - HTML or image  - 
 *    passes through one shared per-host throttle (≥ 5 s, or the site's Crawl-delay if longer).
 *  - Listing-portal hosts are never requested (policy_excluded).
 *  - No cookies, no logins, no referer spoofing, at most 3 redirects, 10 MB per image, 15 s timeout.
 */
import { publicOnlyFetch } from "../net/ssrf";
import {
  canonicalUrl, DEFAULT_TIMEOUT_MS, HostThrottle, MAX_CRAWL_DELAY_MS, MIN_HOST_DELAY_MS, PoliteFetcher, USER_AGENT,
  type FetcherDeps, type FetchResult,
} from "../enrich/fetcher";
import { MAX_IMAGE_BYTES } from "./decode";

/** Listing portals / aggregators / social networks: their images are never fetched (DATA_SOURCES_POLICY). */
const PORTAL_HOSTS = [
  "99acres.com", "housing.com", "magicbricks.com", "nobroker.in", "nobroker.com", "squareyards.com", "commonfloor.com", "makaan.com",
  "proptiger.com", "propequity.in", "anarock.com", "quikr.com", "olx.in", "sulekha.com", "justdial.com", "indiamart.com",
  "facebook.com", "fbcdn.net", "instagram.com", "cdninstagram.com", "linkedin.com", "licdn.com", "twitter.com", "twimg.com", "x.com",
  "youtube.com", "ytimg.com", "pinterest.com", "pinimg.com", "google.com", "googleusercontent.com", "gstatic.com", "ggpht.com",
  "realestateindia.com", "propertywala.com", "roofandfloor.com", "houssed.com", "zillow.com", "nestaway.com", "tribeprop.com",
];

export function isPortalHost(url: string): boolean {
  try {
    const h = new URL(url).hostname.toLowerCase().replace(/^www\./, "");
    return PORTAL_HOSTS.some((b) => h === b || h.endsWith(`.${b}`));
  } catch {
    return true;
  }
}

export type ImageFetch =
  | { ok: true; url: string; finalUrl: string; contentType: string; body: Buffer }
  | { ok: false; url: string; status: number | null; reason: string; robots?: boolean; policy?: boolean };

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

async function readCappedBytes(res: Response, maxBytes: number): Promise<Buffer | null> {
  const len = Number(res.headers.get("content-length") ?? NaN);
  if (Number.isFinite(len) && len > maxBytes) {
    await res.body?.cancel().catch(() => {});
    return null;
  }
  if (!res.body) return Buffer.from(await res.arrayBuffer());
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
  return Buffer.concat(chunks, total);
}

/**
 * One instance per run. All requests (robots.txt, HTML, images) share a per-host throttle.
 */
export class AssetFetcher {
  readonly html: PoliteFetcher;
  private rawFetch: FetchLike;
  private shared: HostThrottle;
  private crawlDelayMs = new Map<string, number>();
  readonly timeoutMs: number;
  requests = 0;

  constructor(deps: FetcherDeps = {}, opts: { timeoutMs?: number } = {}) {
    const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    const now = deps.now ?? Date.now;
    // SSRF guard on every image/HTML/robots request and redirect hop (see FetcherDeps.lookup).
    this.rawFetch = !deps.fetchImpl ? publicOnlyFetch() : deps.lookup ? publicOnlyFetch(deps.fetchImpl, deps.lookup) : deps.fetchImpl;
    this.shared = new HostThrottle({ sleep, now });
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    // PoliteFetcher keeps its own per-host throttle; routing its requests through ours as well means HTML and
    // image requests to the same host are never closer than the delay, whichever path made them.
    this.html = new PoliteFetcher({ fetchImpl: (u, i) => this.throttled(u, i), sleep, now }, { timeoutMs: this.timeoutMs });
  }

  private async throttled(url: string, init?: RequestInit): Promise<Response> {
    const host = new URL(url).host.toLowerCase();
    await this.shared.wait(host, Math.max(MIN_HOST_DELAY_MS, this.crawlDelayMs.get(host) ?? 0));
    this.requests++;
    return this.rawFetch(url, init);
  }

  /** robots.txt verdict for a URL (fetched once per host); remembers the host's Crawl-delay. */
  async allowed(url: string): Promise<{ ok: boolean; note: string }> {
    const r = await this.html.checkRobots(url);
    const host = new URL(url).host.toLowerCase();
    if (r.crawlDelaySec != null) this.crawlDelayMs.set(host, r.crawlDelaySec * 1000);
    if (r.crawlDelaySec != null && r.crawlDelaySec * 1000 > MAX_CRAWL_DELAY_MS) return { ok: false, note: r.note };
    return { ok: await this.html.allowed(url), note: r.note };
  }

  /** A polite HTML GET (robots.txt checked first). */
  async getHtml(url: string): Promise<FetchResult> {
    const c = canonicalUrl(url);
    if (!c) return { ok: false, url, status: null, reason: "invalid URL" };
    if (isPortalHost(c)) return { ok: false, url, status: null, reason: "listing portal / social network: policy_excluded" };
    await this.allowed(c); // learn Crawl-delay before the first page request
    return this.html.get(c, "html");
  }

  /** A polite image GET: robots.txt of the image host on every hop, shared throttle, size cap. */
  async getImage(url: string): Promise<ImageFetch> {
    let current = url;
    try {
      for (let hop = 0; hop <= 3; hop++) {
        if (isPortalHost(current)) return { ok: false, url, status: null, reason: "listing portal / social network host", policy: true };
        const verdict = await this.allowed(current);
        if (!verdict.ok) return { ok: false, url, status: null, reason: `disallowed by robots.txt: ${current}`, robots: true };
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), this.timeoutMs);
        let res: Response;
        try {
          res = await this.throttled(current, {
            method: "GET",
            redirect: "manual",
            signal: ctrl.signal,
            headers: { "User-Agent": USER_AGENT, Accept: "image/avif,image/webp,image/png,image/svg+xml,image/*;q=0.8" },
          });
          if (res.status >= 300 && res.status < 400) {
            const loc = res.headers.get("location");
            await res.body?.cancel().catch(() => {});
            let next: string | null = null;
            try {
              next = loc ? new URL(loc, current).toString() : null;
            } catch {
              next = null;
            }
            if (!next || !/^https?:/i.test(next)) return { ok: false, url, status: res.status, reason: `invalid redirect (${loc ?? "none"})` };
            current = next;
            continue;
          }
          if (res.status < 200 || res.status >= 300) {
            await res.body?.cancel().catch(() => {});
            return { ok: false, url, status: res.status, reason: `HTTP ${res.status}` };
          }
          const ct = (res.headers.get("content-type") ?? "").toLowerCase();
          if (/text\/html|application\/json|javascript/.test(ct)) {
            await res.body?.cancel().catch(() => {});
            return { ok: false, url, status: res.status, reason: `not an image (${ct})` };
          }
          const body = await readCappedBytes(res, MAX_IMAGE_BYTES);
          if (!body) return { ok: false, url, status: res.status, reason: `larger than ${MAX_IMAGE_BYTES / 1024 / 1024} MB` };
          return { ok: true, url, finalUrl: current, contentType: ct, body };
        } finally {
          clearTimeout(timer);
        }
      }
      return { ok: false, url, status: null, reason: "too many redirects" };
    } catch (e) {
      const msg = e instanceof Error ? (e.name === "AbortError" ? `timed out after ${this.timeoutMs / 1000}s` : e.message) : String(e);
      return { ok: false, url, status: null, reason: msg };
    }
  }
}
