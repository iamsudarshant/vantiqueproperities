/**
 * Politeness for every pipeline request (spec GLOBAL RULE 5):
 *   - at most one request START every 2–3 s per domain (2 s + random jitter up to 1 s), or the robots.txt
 *     Crawl-delay when that is longer;
 *   - at most 4 requests in flight per domain;
 *   - exponential backoff on HTTP 429 / 5xx (Retry-After honoured), shared by every worker on that domain.
 *
 * `PipelineFetcher` composes this limiter with the enrichment fetcher's robots.txt parser, User-Agent and
 * URL helpers (src/lib/enrich/fetcher.ts). It never follows a redirect off-site, never sends cookies or forms,
 * and reports CAPTCHA / login pages so the adapter can return blocked_captcha / blocked_auth (rule 6).
 *
 * Clock, randomness and network are injectable, so the timing is unit-tested with a fake clock.
 */
import { MAX_CRAWL_DELAY_MS, USER_AGENT, canonicalUrl, isAllowed, parseRobots, sameSite, siteHost, type RobotsPolicy } from "../enrich/fetcher";

export type Clock = { now(): number; sleep(ms: number): Promise<void> };
export const realClock: Clock = { now: () => Date.now(), sleep: (ms) => new Promise((r) => setTimeout(r, ms)) };

export const DEFAULT_MIN_INTERVAL_MS = 2_000;
export const DEFAULT_JITTER_MS = 1_000;
export const MAX_PARALLEL_PER_DOMAIN = 4;
export const BACKOFF_BASE_MS = 5_000;
export const BACKOFF_MAX_MS = 5 * 60_000;

export type LimiterOptions = {
  minIntervalMs?: number;
  jitterMs?: number;
  maxConcurrent?: number;
  backoffBaseMs?: number;
  backoffMaxMs?: number;
  clock?: Clock;
  random?: () => number;
};

type DomainState = {
  active: number;
  nextStart: number;
  blockedUntil: number;
  failures: number;
  intervalMs: number | null;
  waiters: (() => void)[];
};

export class DomainLimiter {
  readonly minIntervalMs: number;
  readonly jitterMs: number;
  readonly maxConcurrent: number;
  readonly backoffBaseMs: number;
  readonly backoffMaxMs: number;
  private clock: Clock;
  private random: () => number;
  private domains = new Map<string, DomainState>();

  constructor(opts: LimiterOptions = {}) {
    this.minIntervalMs = opts.minIntervalMs ?? DEFAULT_MIN_INTERVAL_MS;
    this.jitterMs = opts.jitterMs ?? DEFAULT_JITTER_MS;
    this.maxConcurrent = Math.min(opts.maxConcurrent ?? MAX_PARALLEL_PER_DOMAIN, MAX_PARALLEL_PER_DOMAIN);
    this.backoffBaseMs = opts.backoffBaseMs ?? BACKOFF_BASE_MS;
    this.backoffMaxMs = opts.backoffMaxMs ?? BACKOFF_MAX_MS;
    this.clock = opts.clock ?? realClock;
    this.random = opts.random ?? Math.random;
  }

  private st(domain: string): DomainState {
    let s = this.domains.get(domain);
    if (!s) {
      s = { active: 0, nextStart: 0, blockedUntil: 0, failures: 0, intervalMs: null, waiters: [] };
      this.domains.set(domain, s);
    }
    return s;
  }

  /** A longer per-domain interval (robots.txt Crawl-delay). Never shorter than the default. */
  setMinInterval(domain: string, ms: number) {
    this.st(domain).intervalMs = Math.max(this.minIntervalMs, ms);
  }

  /** Wait for a slot; returns `release`, which must be called when the request finishes. */
  async acquire(domain: string): Promise<() => void> {
    const s = this.st(domain);
    while (s.active >= this.maxConcurrent) await new Promise<void>((r) => s.waiters.push(r));
    s.active++;
    // Reserve the start time synchronously so concurrent callers are spaced, not bunched.
    const now = this.clock.now();
    const start = Math.max(now, s.nextStart, s.blockedUntil);
    const interval = s.intervalMs ?? this.minIntervalMs;
    s.nextStart = start + interval + Math.floor(this.random() * this.jitterMs);
    if (start > now) await this.clock.sleep(start - now);
    // A 429/5xx seen while we slept pushes us back further.
    for (let t = this.clock.now(); t < s.blockedUntil; t = this.clock.now()) await this.clock.sleep(s.blockedUntil - t);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      s.active--;
      s.waiters.shift()?.();
    };
  }

  async schedule<T>(domain: string, fn: () => Promise<T>): Promise<T> {
    const release = await this.acquire(domain);
    try {
      return await fn();
    } finally {
      release();
    }
  }

  /** Record a 429/5xx: every request to the domain waits base·2^(n-1) (or Retry-After, if longer). Returns the wait. */
  penalize(domain: string, retryAfterMs?: number | null): number {
    const s = this.st(domain);
    s.failures++;
    const exp = Math.min(this.backoffBaseMs * 2 ** (s.failures - 1), this.backoffMaxMs);
    const wait = Math.min(Math.max(exp, retryAfterMs ?? 0), this.backoffMaxMs);
    s.blockedUntil = Math.max(s.blockedUntil, this.clock.now() + wait);
    return wait;
  }

  /** A successful response resets the backoff exponent. */
  reward(domain: string) {
    this.st(domain).failures = 0;
  }

  snapshot(domain: string) {
    const s = this.st(domain);
    return { active: s.active, waiting: s.waiters.length, nextStart: s.nextStart, blockedUntil: s.blockedUntil, failures: s.failures };
  }
}

/* ---------------------------------------------------------------- fetcher */

export type FetchErrorCode =
  | "robots_disallowed" | "http_4xx" | "http_404" | "http_429" | "http_5xx" | "timeout" | "network" | "too_large" | "redirect_offsite" | "invalid_url";

export type PipelineFetchResult =
  | { ok: true; url: string; finalUrl: string; status: number; contentType: string; body: Buffer; fetchedAt: Date; text(): string }
  | { ok: false; url: string; status: number | null; errorCode: FetchErrorCode; reason: string };

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export type PipelineFetcherOptions = {
  limiter?: DomainLimiter;
  fetchImpl?: FetchLike;
  clock?: Clock;
  timeoutMs?: number;
  maxBytes?: number;
  /** Retries after a 429/5xx/network error (each after the limiter's backoff). */
  maxRetries?: number;
};

type RobotsEntry = { policy: RobotsPolicy; note: string };

function retryAfterMs(h: string | null, nowMs: number): number | null {
  if (!h) return null;
  const secs = Number(h);
  if (Number.isFinite(secs)) return Math.max(0, secs * 1000);
  const t = Date.parse(h);
  return Number.isNaN(t) ? null : Math.max(0, t - nowMs);
}

async function readCapped(res: Response, max: number): Promise<Buffer | null> {
  const len = Number(res.headers.get("content-length") ?? NaN);
  if (Number.isFinite(len) && len > max) {
    await res.body?.cancel().catch(() => {});
    return null;
  }
  if (!res.body) {
    const b = Buffer.from(await res.arrayBuffer());
    return b.byteLength > max ? null : b;
  }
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
  return Buffer.concat(chunks);
}

/** Heuristic: does this HTML look like a CAPTCHA or a login wall? Adapters then return blocked_* and stop on the source. */
export function detectBlock(html: string): "captcha" | "auth" | null {
  const h = html.slice(0, 200_000);
  if (/g-recaptcha|recaptcha\/api|hcaptcha|cf-turnstile|captcha[-_ ]?(?:image|code|text|input)|enter the (?:characters|code) (?:shown|displayed)|id=["']captcha/i.test(h)) return "captcha";
  if (/<input[^>]+type=["']?password|please (?:log|sign) ?in to continue|session (?:has )?expired/i.test(h)) return "auth";
  return null;
}

export class PipelineFetcher {
  readonly limiter: DomainLimiter;
  private fetchImpl: FetchLike;
  private clock: Clock;
  private robots = new Map<string, Promise<RobotsEntry>>();
  readonly timeoutMs: number;
  readonly maxBytes: number;
  readonly maxRetries: number;
  requests = 0;

  constructor(opts: PipelineFetcherOptions = {}) {
    this.clock = opts.clock ?? realClock;
    this.limiter = opts.limiter ?? new DomainLimiter({ clock: this.clock });
    this.fetchImpl = opts.fetchImpl ?? ((u, i) => fetch(u, i));
    this.timeoutMs = opts.timeoutMs ?? 20_000;
    this.maxBytes = opts.maxBytes ?? 25 * 1024 * 1024;
    this.maxRetries = opts.maxRetries ?? 3;
  }

  /** One limited request (no redirects followed). Retries 429/5xx/network errors with backoff. */
  private async limitedGet(url: string, accept: string): Promise<Response | { error: FetchErrorCode; status: number | null; reason: string }> {
    const domain = siteHost(url);
    for (let attempt = 0; ; attempt++) {
      let res: Response | null = null;
      let err: unknown = null;
      await this.limiter.schedule(domain, async () => {
        this.requests++;
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), this.timeoutMs);
        try {
          res = await this.fetchImpl(url, {
            method: "GET",
            redirect: "manual",
            signal: ctrl.signal,
            headers: { "User-Agent": USER_AGENT, Accept: accept, "Accept-Language": "en-IN,en;q=0.8" },
          });
        } catch (e) {
          err = e;
        } finally {
          clearTimeout(timer);
        }
      });
      const r = res as Response | null;
      const retriable = err != null || (r != null && (r.status === 429 || r.status >= 500));
      if (!retriable) {
        this.limiter.reward(domain);
        return r!;
      }
      const wait = this.limiter.penalize(domain, r ? retryAfterMs(r.headers.get("retry-after"), this.clock.now()) : null);
      await r?.body?.cancel().catch(() => {});
      if (attempt >= this.maxRetries) {
        if (err) {
          const timeout = err instanceof Error && err.name === "AbortError";
          return { error: timeout ? "timeout" : "network", status: null, reason: timeout ? `timed out after ${this.timeoutMs / 1000}s` : err instanceof Error ? err.message : String(err) };
        }
        return { error: r!.status === 429 ? "http_429" : "http_5xx", status: r!.status, reason: `HTTP ${r!.status} after ${attempt + 1} attempt(s); backing off ${Math.round(wait / 1000)}s` };
      }
    }
  }

  private loadRobots(url: string): Promise<RobotsEntry> {
    const u = new URL(url);
    const host = u.host.toLowerCase();
    let p = this.robots.get(host);
    if (!p) {
      p = (async (): Promise<RobotsEntry> => {
        const r = await this.limitedGet(`${u.protocol}//${u.host}/robots.txt`, "text/plain,*/*;q=0.5");
        if (!(r instanceof Response)) return { policy: parseRobots("User-agent: *\nDisallow: /", USER_AGENT), note: `robots.txt unreachable (${r.reason}): disallow all` };
        if (r.status >= 200 && r.status < 300) {
          const body = (await readCapped(r, 512 * 1024))?.toString("utf8") ?? "";
          return { policy: parseRobots(body, USER_AGENT), note: `robots.txt ${r.status}` };
        }
        await r.body?.cancel().catch(() => {});
        if (r.status >= 400 && r.status < 500 && r.status !== 401 && r.status !== 403) {
          return { policy: parseRobots("", USER_AGENT), note: `robots.txt ${r.status}: no restrictions` };
        }
        return { policy: parseRobots("User-agent: *\nDisallow: /", USER_AGENT), note: `robots.txt ${r.status}: disallow all` };
      })();
      this.robots.set(host, p);
    }
    return p;
  }

  /** May this URL be fetched? Applies Crawl-delay to the limiter as a side effect. */
  async allowed(url: string): Promise<{ allowed: boolean; note: string }> {
    const entry = await this.loadRobots(url);
    const cd = entry.policy.crawlDelaySec;
    if (cd != null) {
      if (cd * 1000 > MAX_CRAWL_DELAY_MS) return { allowed: false, note: `${entry.note}; Crawl-delay ${cd}s exceeds ${MAX_CRAWL_DELAY_MS / 1000}s` };
      this.limiter.setMinInterval(siteHost(url), cd * 1000);
    }
    const u = new URL(url);
    return { allowed: isAllowed(entry.policy, u.pathname + u.search), note: entry.note };
  }

  /**
   * GET under robots.txt with ≤ 3 same-site redirects (each hop checked). Query strings are kept
   * (unlike the site crawler) because document and API URLs need them.
   */
  async get(url: string, opts: { accept?: string } = {}): Promise<PipelineFetchResult> {
    let current: string;
    try {
      const u = new URL(url);
      if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error("protocol");
      current = u.toString();
    } catch {
      return { ok: false, url, status: null, errorCode: "invalid_url", reason: "invalid URL" };
    }
    const accept = opts.accept ?? "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.5";
    for (let hop = 0; hop <= 3; hop++) {
      const rb = await this.allowed(current);
      if (!rb.allowed) return { ok: false, url, status: null, errorCode: "robots_disallowed", reason: `disallowed by robots.txt (${rb.note}): ${current}` };
      const fetchedAt = new Date(this.clock.now());
      const r = await this.limitedGet(current, accept);
      if (!(r instanceof Response)) return { ok: false, url, status: r.status, errorCode: r.error, reason: r.reason };
      if (r.status >= 300 && r.status < 400) {
        const loc = r.headers.get("location");
        await r.body?.cancel().catch(() => {});
        let next: string | null = null;
        try {
          next = loc ? new URL(loc, current).toString() : null;
        } catch {
          next = null;
        }
        if (!next || !canonicalUrl(next) || !sameSite(next, url)) return { ok: false, url, status: r.status, errorCode: "redirect_offsite", reason: `redirect off-site or invalid (${loc ?? "none"})` };
        current = next;
        continue;
      }
      if (r.status < 200 || r.status >= 300) {
        await r.body?.cancel().catch(() => {});
        return { ok: false, url, status: r.status, errorCode: r.status === 404 ? "http_404" : "http_4xx", reason: `HTTP ${r.status}` };
      }
      const body = await readCapped(r, this.maxBytes);
      if (!body) return { ok: false, url, status: r.status, errorCode: "too_large", reason: `larger than ${Math.round(this.maxBytes / 1024 / 1024)} MB` };
      const contentType = (r.headers.get("content-type") ?? "").toLowerCase();
      return { ok: true, url, finalUrl: current, status: r.status, contentType, body, fetchedAt, text: () => body.toString("utf8") };
    }
    return { ok: false, url, status: null, errorCode: "redirect_offsite", reason: "too many redirects" };
  }
}
