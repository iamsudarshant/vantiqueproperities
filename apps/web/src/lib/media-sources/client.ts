/**
 * Network access for the media-source importer. Every request follows docs/DATA_SOURCES_POLICY.md:
 *
 *  - HTML pages and images on developer sites / Wikimedia go through the existing AssetFetcher
 *    (src/lib/assets/download.ts, imported unchanged): robots.txt of each host on every hop, ≥ 5 s per host
 *    (or the site's Crawl-delay), generic User-Agent, SSRF guard, no cookies, size caps, portal hosts refused.
 *  - Two narrow additions, with the SAME rules (robots.txt checked through the AssetFetcher, generic UA, ≥ 5 s per
 *    host, SSRF guard, size cap, no redirects followed):
 *      · `getPlatformImage` - YouTube thumbnails (i.ytimg.com) of videos the developer embeds on its own official
 *        page. AssetFetcher refuses youtube/ytimg hosts as "social network" for page scraping; a thumbnail of an
 *        embedded official video is the only YouTube request made, and nothing else is ever read from YouTube.
 *      · `getJson` - documented public APIs (Openverse, Mapillary). If robots.txt disallows the API path the call
 *        is refused before any API request (both currently disallow it; see docs/IMAGE_SOURCES.md).
 */
import { AssetFetcher, type ImageFetch } from "../assets/download";
import { MAX_IMAGE_BYTES } from "../assets/decode";
import { DEFAULT_TIMEOUT_MS, HostThrottle, MIN_HOST_DELAY_MS, USER_AGENT, type FetcherDeps } from "../enrich/fetcher";
import { publicOnlyFetch } from "../net/ssrf";

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

/** Hosts reachable through `getPlatformImage`: YouTube thumbnails and Wikimedia's file server. */
const PLATFORM_IMAGE_HOSTS = new Set(["i.ytimg.com", "img.youtube.com", "upload.wikimedia.org"]);

/**
 * Wikimedia's User-Agent policy requires contact information (a website or e-mail) and answers 429 to generic
 * clients on upload.wikimedia.org. We send the same product token (so robots.txt groups still match) plus the
 * operator's PUBLIC website from MEDIA_SOURCES_CONTACT_URL (never a personal e-mail). Unset → Wikimedia downloads
 * are not attempted.
 */
export function wikimediaUserAgent(contact = process.env.MEDIA_SOURCES_CONTACT_URL): string | null {
  const c = (contact ?? "").trim();
  if (!/^https:\/\/[a-z0-9.-]+\.[a-z]{2,}(\/\S*)?$/i.test(c) || /localhost|127\.0\.0\.1/i.test(c)) return null;
  return USER_AGENT.replace(/\)$/, `; +${c})`);
}

export type JsonFetch = { ok: true; json: unknown } | { ok: false; reason: string; robots?: boolean; status?: number | null };

/**
 * The body, or null when it is larger than `max` bytes. Streams the body and aborts as soon as the count passes
 * `max`, so a chunked / unknown-length response is never buffered whole (exported for tests).
 */
export async function readCapped(res: Response, max: number): Promise<Buffer | null> {
  const len = Number(res.headers.get("content-length") ?? NaN);
  if (Number.isFinite(len) && len > max) {
    await res.body?.cancel().catch(() => {});
    return null;
  }
  if (!res.body) return Buffer.alloc(0);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks, total);
}

export class SourceClient {
  readonly assets: AssetFetcher;
  private raw: FetchLike;
  private throttle: HostThrottle;
  private extraRequests = 0;

  constructor(deps: FetcherDeps = {}) {
    this.assets = new AssetFetcher(deps);
    this.raw = !deps.fetchImpl ? publicOnlyFetch() : deps.lookup ? publicOnlyFetch(deps.fetchImpl, deps.lookup) : deps.fetchImpl;
    this.throttle = new HostThrottle({ sleep: deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))), now: deps.now ?? Date.now });
  }

  get requests() {
    return this.assets.requests + this.extraRequests;
  }

  private async guardedGet(url: string, headers: Record<string, string>, userAgent = USER_AGENT): Promise<Response> {
    const host = new URL(url).host.toLowerCase();
    await this.throttle.wait(host, MIN_HOST_DELAY_MS);
    this.extraRequests++;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), DEFAULT_TIMEOUT_MS);
    try {
      return await this.raw(url, { method: "GET", redirect: "manual", signal: ctrl.signal, headers: { "User-Agent": userAgent, ...headers } });
    } finally {
      clearTimeout(timer);
    }
  }

  /** A YouTube thumbnail or a Wikimedia file (robots.txt of the host honoured). */
  async getPlatformImage(url: string): Promise<ImageFetch> {
    let host: string;
    try {
      host = new URL(url).hostname.toLowerCase();
    } catch {
      return { ok: false, url, status: null, reason: "invalid URL" };
    }
    if (!PLATFORM_IMAGE_HOSTS.has(host)) return { ok: false, url, status: null, reason: `not a thumbnail host: ${host}`, policy: true };
    let ua = USER_AGENT;
    if (host === "upload.wikimedia.org") {
      const w = wikimediaUserAgent();
      if (!w) return { ok: false, url, status: null, reason: "Wikimedia requires a User-Agent with contact info: set MEDIA_SOURCES_CONTACT_URL to the public website", policy: true };
      ua = w;
    }
    const verdict = await this.assets.allowed(url);
    if (!verdict.ok) return { ok: false, url, status: null, reason: `disallowed by robots.txt: ${url}`, robots: true };
    try {
      const res = await this.guardedGet(url, { Accept: "image/jpeg,image/webp,image/*;q=0.8" }, ua);
      if (res.status !== 200) {
        await res.body?.cancel().catch(() => {});
        return { ok: false, url, status: res.status, reason: `HTTP ${res.status}` };
      }
      const body = await readCapped(res, MAX_IMAGE_BYTES);
      if (!body) return { ok: false, url, status: 200, reason: "too large" };
      return { ok: true, url, finalUrl: url, contentType: res.headers.get("content-type") ?? "", body };
    } catch (e) {
      return { ok: false, url, status: null, reason: e instanceof Error ? e.message : String(e) };
    }
  }

  /** A JSON API GET, refused up front when the host's robots.txt disallows the path. */
  async getJson(url: string, headers: Record<string, string> = {}): Promise<JsonFetch> {
    const verdict = await this.assets.allowed(url);
    if (!verdict.ok) return { ok: false, reason: `robots.txt disallows ${new URL(url).host}${new URL(url).pathname} for all user agents (${verdict.note})`, robots: true };
    try {
      const res = await this.guardedGet(url, { Accept: "application/json", ...headers });
      if (res.status !== 200) {
        await res.body?.cancel().catch(() => {});
        return { ok: false, reason: `HTTP ${res.status}`, status: res.status };
      }
      const body = await readCapped(res, 2 * 1024 * 1024);
      if (!body) return { ok: false, reason: "response too large" };
      return { ok: true, json: JSON.parse(body.toString("utf8")) };
    } catch (e) {
      return { ok: false, reason: e instanceof Error ? e.message : String(e) };
    }
  }
}
