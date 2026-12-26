import { promises as dnsPromises } from "node:dns";
import { normalizeIp } from "./ip";

/**
 * Search-crawler verification (owner decision 4: never block real search crawlers).
 *
 * A User-Agent claiming Googlebot or Bingbot is verified the way Google and Microsoft document it: reverse DNS of
 * the address must end in the crawler's domain, and a forward lookup of that host name must return the same
 * address. The User-Agent alone never grants anything.
 *
 * Results are cached per IP (verified/fake 24 h, unknown 10 min). A DNS timeout or error gives "unknown", which
 * is treated like an ordinary visitor: normal limits, never auto-blocked for the crawler claim itself.
 * Verification runs in the background; the request that triggers it is not delayed.
 *
 * AI crawlers (GPTBot, ClaudeBot, PerplexityBot, Google-Extended, CCBot) are allowed (owner decision 12) and get the
 * ordinary anonymous limits; they are not "verified crawlers" here.
 */

export type CrawlerName = "googlebot" | "bingbot";
export type CrawlerStatus = "verified" | "fake" | "unknown";

const CLAIMS: { name: CrawlerName; ua: RegExp; domains: string[] }[] = [
  {
    name: "googlebot",
    // Googlebot, Googlebot-Image/News/Video, Storebot-Google, Google-InspectionTool, AdsBot-Google
    ua: /\b(googlebot|storebot-google|google-inspectiontool|adsbot-google|mediapartners-google)\b/i,
    domains: ["googlebot.com", "google.com", "googleusercontent.com"],
  },
  { name: "bingbot", ua: /\b(bingbot|adidxbot|bingpreview|msnbot)\b/i, domains: ["search.msn.com"] },
];

/** Which verifiable crawler a User-Agent claims to be, if any. */
export function claimedCrawler(ua: string | null | undefined): CrawlerName | null {
  if (!ua) return null;
  for (const c of CLAIMS) if (c.ua.test(ua)) return c.name;
  return null;
}

/** True when `host` is the domain itself or a sub-domain of it (so "evilgooglebot.com" does not pass). */
export function hostInDomains(host: string, domains: readonly string[]): boolean {
  const h = host.toLowerCase().replace(/\.$/, "");
  return domains.some((d) => h === d || h.endsWith(`.${d}`));
}

export type Resolver = {
  reverse(ip: string): Promise<string[]>;
  /** A and AAAA lookups of `host`. */
  forward(host: string): Promise<string[]>;
};

export const systemResolver: Resolver = {
  reverse: (ip) => dnsPromises.reverse(ip),
  forward: async (host) => {
    const [a, aaaa] = await Promise.allSettled([dnsPromises.resolve4(host), dnsPromises.resolve6(host)]);
    return [...(a.status === "fulfilled" ? a.value : []), ...(aaaa.status === "fulfilled" ? aaaa.value : [])];
  },
};

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("dns timeout")), ms);
    (t as { unref?: () => void }).unref?.();
    p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}

/**
 * Reverse + forward DNS verification. "fake" only on a definite answer (a PTR outside the crawler's domains, a
 * forward lookup that does not return the address, or no PTR record at all); timeouts and other errors are "unknown".
 */
export async function verifyCrawler(ip: string, claim: CrawlerName, resolver: Resolver = systemResolver, timeoutMs = 1500): Promise<CrawlerStatus> {
  const addr = normalizeIp(ip);
  const spec = CLAIMS.find((c) => c.name === claim);
  if (!addr || !spec) return "fake";
  let hosts: string[];
  try {
    hosts = await withTimeout(resolver.reverse(addr), timeoutMs);
  } catch (e) {
    const code = (e as { code?: string })?.code;
    return code === "ENOTFOUND" || code === "ENODATA" ? "fake" : "unknown";
  }
  const candidates = hosts.filter((h) => hostInDomains(h, spec.domains));
  if (!candidates.length) return "fake";
  for (const host of candidates.slice(0, 3)) {
    try {
      const addrs = (await withTimeout(resolver.forward(host), timeoutMs)).map((a) => normalizeIp(a));
      if (addrs.includes(addr)) return "verified";
    } catch {
      return "unknown";
    }
  }
  return "fake";
}

type CrawlerCacheEntry = { status: CrawlerStatus | "pending"; at: number };

declare global {
  var __vpCrawlerCache: Map<string, CrawlerCacheEntry> | undefined;
}

function crawlerCache(): Map<string, CrawlerCacheEntry> {
  globalThis.__vpCrawlerCache ??= new Map();
  return globalThis.__vpCrawlerCache;
}

const TTL_DEFINITE = 24 * 3600_000;
const TTL_UNKNOWN = 10 * 60_000;

/**
 * Cached status for a request that claims to be a crawler. Returns "pending" (and starts a background check) the
 * first time an address is seen. `onResult` is called once when a background check finishes.
 */
export function crawlerStatus(
  ip: string,
  claim: CrawlerName,
  onResult?: (status: CrawlerStatus) => void,
  resolver: Resolver = systemResolver,
): CrawlerStatus | "pending" {
  const cache = crawlerCache();
  const key = `${claim}|${ip}`;
  const hit = cache.get(key);
  const now = Date.now();
  if (hit) {
    const ttl = hit.status === "unknown" ? TTL_UNKNOWN : hit.status === "pending" ? 30_000 : TTL_DEFINITE;
    if (now - hit.at < ttl) return hit.status;
  }
  cache.set(key, { status: "pending", at: now });
  if (cache.size > 50_000) for (const [k, v] of cache) if (now - v.at > TTL_DEFINITE) cache.delete(k);
  void verifyCrawler(ip, claim, resolver)
    .catch((): CrawlerStatus => "unknown")
    .then((status) => {
      cache.set(key, { status, at: Date.now() });
      onResult?.(status);
    });
  return "pending";
}

/**
 * True when DNS verified this address as Googlebot or Bingbot within the last 24 h. Used so an address is never
 * auto-blocked on the strength of OTHER requests (e.g. a forged X-Forwarded-For naming a real crawler's IP).
 */
export function recentlyVerifiedCrawler(ip: string, now = Date.now()): boolean {
  const cache = crawlerCache();
  for (const claim of ["googlebot", "bingbot"] as const) {
    const hit = cache.get(`${claim}|${ip}`);
    if (hit && hit.status === "verified" && now - hit.at < TTL_DEFINITE) return true;
  }
  return false;
}

/** Test helper. */
export function resetCrawlerCacheForTests(): void {
  globalThis.__vpCrawlerCache = undefined;
}
