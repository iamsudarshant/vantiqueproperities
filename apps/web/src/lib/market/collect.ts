import "server-only";
/**
 * Automated market-data collection from the portals the 2026-11-17 audit cleared (robots.txt AND terms):
 * Housiey and Mumbai Property Exchange. docs/MARKET_DATA.md.
 *
 * Politeness (lib/enrich/fetcher.ts PoliteFetcher, reused unchanged):
 *  - generic User-Agent, no cookies / logins / forms / CAPTCHA handling;
 *  - robots.txt fetched first and checked for every URL and every redirect hop (401/403/429/5xx = disallow all);
 *  - ≥ 5 s between requests to a host (stricter than the 2–3 s asked for), longer if Crawl-delay says so;
 *  - 15 s timeout, HTML/XML only.
 * Every page and sitemap is cached in data/raw/market/<source>/ (14 days for pages, 1 day for sitemaps), so re-runs
 * and parser fixes cost no requests. Three consecutive 403/429 answers stop the run (we are being refused: respect it).
 * Only project pages are fetched; images are never requested.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { query } from "../db";
import { extractSitemapLocs, PoliteFetcher, type FetcherDeps } from "../enrich/fetcher";
import { normName } from "../enrich/match";
import { audit } from "../sources/store";
import { extractFor, hasMarketFacts, isHousieyProjectUrl, isMpeProjectUrl, type AutomatedSource, type MarketExtract } from "./adapters";
import { matchByName, matchByRera, type MarketMatch, type ProjectCandidate } from "./match";
import { isUnknownRera, recordListingExtra, recordNewProject } from "./listing-extra";
import { upsertAutomated } from "./store";

export const MARKET_CACHE_DIR = path.resolve(process.cwd(), "..", "..", "data", "raw", "market");
const PAGE_TTL_MS = 14 * 24 * 3600_000;
const SITEMAP_TTL_MS = 24 * 3600_000;

/** Entry points: the sitemap index each site lists in robots.txt, and which child sitemaps cover MMR projects. */
const SITES: Record<AutomatedSource, { sitemapIndex: string; childSitemap: (loc: string) => boolean; isProject: (u: string) => boolean }> = {
  housiey: {
    sitemapIndex: "https://housiey.com/sitemap-index.xml",
    // Housiey groups MMR (Mumbai, Thane, Navi Mumbai, Palghar, Raigad) under "projects-mumbai".
    childSitemap: (loc) => /\/sitemaps\/projects-(?:mumbai|thane|navi-mumbai)\.xml$/i.test(loc),
    isProject: isHousieyProjectUrl,
  },
  mpe: {
    sitemapIndex: "https://www.mumbaipropertyexchange.com/sitemap_index.xml",
    childSitemap: (loc) => /\/sitemap-projects\.xml$/i.test(loc),
    isProject: isMpeProjectUrl,
  },
};

export type CollectOptions = {
  source: AutomatedSource;
  maxPages: number;
  offset?: number;
  /** Explicit page URLs instead of the sitemap. */
  urls?: string[];
  refetch?: boolean;
  /** Process cached pages only (e.g. filled from Common Crawl by scripts/mpe-archive.ts); never request a page. */
  cacheOnly?: boolean;
  /** Process the sitemap from the end (MPE lists its oldest, pre-RERA pages first). */
  newestFirst?: boolean;
  /** Extra minimum gap between page requests (on top of the fetcher's ≥ 5 s), e.g. 45 000 for a rate-limited site. */
  minPageDelayMs?: number;
  /** Stop after this many consecutive 403/429 answers (default 3; 1 = stop on the first refusal). */
  maxRefusals?: number;
  sleep?: (ms: number) => Promise<void>;
  dryRun?: boolean;
  cacheDir?: string;
  log?: (line: string) => void;
  deps?: FetcherDeps;
};

export type CollectReport = {
  source: AutomatedSource;
  urlsInSitemap: number;
  pages: number;
  fetched: number;
  fromCache: number;
  failed: number;
  notProject: number;
  noFacts: number;
  matched: number;
  matchedByRera: number;
  matchedByName: number;
  unmatched: number;
  stored: number;
  withPrice: number;
  withConfigs: number;
  /** MPE extras: location candidates added, project fields filled, new (unregistered) projects queued. */
  pinsAdded: number;
  fieldsFilled: number;
  newProjects: number;
  stoppedBy: "done" | "refused" | "robots";
  skipReasons: Record<string, number>;
  samples: Array<{ url: string; outcome: string }>;
};

type Cached = { url: string; fetchedAt: string; status: number; finalUrl: string };

class PageCache {
  constructor(private dir: string) {}
  private file(url: string, ext: string) {
    return path.join(this.dir, `${createHash("sha256").update(url).digest("hex").slice(0, 32)}.${ext}`);
  }
  get(url: string, ttlMs: number): { body: string; meta: Cached } | null {
    const f = this.file(url, "body");
    const m = this.file(url, "json");
    if (!existsSync(f) || !existsSync(m)) return null;
    if (Date.now() - statSync(m).mtimeMs > ttlMs) return null;
    try {
      return { body: readFileSync(f, "utf8"), meta: JSON.parse(readFileSync(m, "utf8")) as Cached };
    } catch {
      return null;
    }
  }
  put(url: string, body: string, meta: Cached) {
    mkdirSync(this.dir, { recursive: true });
    writeFileSync(this.file(url, "body"), body);
    writeFileSync(this.file(url, "json"), JSON.stringify(meta));
  }
}

const sqlNow = () => new Date().toISOString().slice(0, 19).replace("T", " ");

async function knownRera(ids: string[]): Promise<Map<string, { projectId: number }>> {
  if (!ids.length) return new Map();
  const rows = await query<{ rera_id: string; project_id: number | null }>(
    `SELECT rera_id, project_id FROM rera_registrations WHERE rera_id IN (${ids.map(() => "?").join(",")})`,
    ids,
  );
  return new Map(rows.filter((r) => r.project_id != null).map((r) => [r.rera_id, { projectId: Number(r.project_id) }]));
}

async function nameCandidates(name: string): Promise<ProjectCandidate[]> {
  const key = normName(name);
  if (key.length < 5) return [];
  const rows = await query<{ id: number; rera_id: string; name: string; developer: string | null; grp: string | null; place: string | null; pincode: string | null }>(
    `SELECT p.id, MIN(r.rera_id) rera_id, p.name, d.legal_name developer, g.name grp,
            CONCAT_WS(' ', t.name, di.name, p.address, MAX(r.registered_name)) place, p.pincode
       FROM projects p JOIN rera_registrations r ON r.project_id = p.id
       LEFT JOIN developers d ON d.id = p.developer_id LEFT JOIN developer_groups g ON g.id = COALESCE(p.developer_group_id, d.group_id)
       LEFT JOIN geo_areas t ON t.id = p.taluka_id LEFT JOIN geo_areas di ON di.id = p.district_id
      WHERE UPPER(REGEXP_REPLACE(p.name, '[^A-Za-z0-9]', '')) = ? OR UPPER(REGEXP_REPLACE(r.registered_name, '[^A-Za-z0-9]', '')) = ?
      GROUP BY p.id LIMIT 20`,
    [key, key],
  );
  return rows.map((r) => ({
    projectId: Number(r.id), reraId: r.rera_id, name: name && normName(r.name) === key ? r.name : name,
    developer: [r.developer, r.grp].filter(Boolean).join(" "), place: r.place, pincode: r.pincode,
  }));
}

export async function matchExtract(e: MarketExtract): Promise<MarketMatch> {
  const byRera = matchByRera(e.reraIds, await knownRera(e.reraIds));
  if (byRera) return byRera;
  if (!e.name) return { ok: false, reason: "no RERA number and no project name on the page" };
  return matchByName(e, await nameCandidates(e.name));
}

/** Run one collection. Writes nothing when dryRun. */
export async function collect(opts: CollectOptions): Promise<CollectReport> {
  const site = SITES[opts.source];
  const log = opts.log ?? (() => {});
  const cache = new PageCache(path.join(opts.cacheDir ?? MARKET_CACHE_DIR, opts.source));
  // Sitemaps can be several MB; pages are far smaller. One fetcher = one per-host throttle for the whole run.
  const fetcher = new PoliteFetcher(opts.deps ?? {}, { maxBytes: 16 * 1024 * 1024 });
  const report: CollectReport = {
    source: opts.source, urlsInSitemap: 0, pages: 0, fetched: 0, fromCache: 0, failed: 0, notProject: 0, noFacts: 0, matched: 0, matchedByRera: 0,
    matchedByName: 0, unmatched: 0, stored: 0, withPrice: 0, withConfigs: 0, pinsAdded: 0, fieldsFilled: 0, newProjects: 0, stoppedBy: "done", skipReasons: {}, samples: [],
  };
  const skip = (reason: string, url: string) => {
    const key = reason.replace(/P[RMCP]?\d{8,13}(?:, P[RMCP]?\d{8,13})*/g, "<id>");
    report.skipReasons[key] = (report.skipReasons[key] ?? 0) + 1;
    if (report.samples.length < 40) report.samples.push({ url, outcome: `skipped: ${reason}` });
  };
  let refusals = 0;
  const maxRefusals = Math.max(1, opts.maxRefusals ?? 3);
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let lastPageAt = 0;

  const getCached = async (url: string, kind: "html" | "xml", ttl: number): Promise<{ body: string; fetchedAt: string } | null> => {
    if (opts.cacheOnly) ttl = Number.MAX_SAFE_INTEGER; // stale sitemap / pages are fine: no requests in this mode
    if (!opts.refetch) {
      const c = cache.get(url, ttl);
      if (c) {
        if (kind === "html") report.fromCache++;
        return { body: c.body, fetchedAt: c.meta.fetchedAt };
      }
    }
    if (kind === "html" && opts.cacheOnly) return null;
    if (kind === "html" && opts.minPageDelayMs) {
      const wait = lastPageAt + opts.minPageDelayMs - Date.now();
      if (wait > 0) await sleep(wait);
      lastPageAt = Date.now();
    }
    const r = await fetcher.get(url, kind);
    if (!r.ok) {
      if (r.status === 403 || r.status === 429) refusals++;
      log(`  ✗ ${url}: ${r.reason}`);
      return null;
    }
    refusals = 0;
    const fetchedAt = sqlNow();
    cache.put(url, r.body, { url, fetchedAt, status: r.status, finalUrl: r.finalUrl });
    if (kind === "html") report.fetched++;
    return { body: r.body, fetchedAt };
  };

  // Robots first (also tells us the sitemaps it lists).
  const robots = await fetcher.checkRobots(site.sitemapIndex.replace(/\/[^/]*$/, "/"));
  log(`robots.txt: ${robots.note}`);
  lastPageAt = Date.now(); // the robots.txt request counts toward the per-page gap

  let urls: string[];
  if (opts.urls?.length) {
    urls = opts.urls;
  } else {
    const idx = await getCached(site.sitemapIndex, "xml", SITEMAP_TTL_MS);
    if (!idx) {
      report.stoppedBy = robots.allowed ? "refused" : "robots";
      return report;
    }
    const children = extractSitemapLocs(idx.body).filter(site.childSitemap);
    urls = [];
    for (const c of children) {
      const sm = await getCached(c, "xml", SITEMAP_TTL_MS);
      if (sm) urls.push(...extractSitemapLocs(sm.body));
    }
  }
  urls = [...new Set(urls)].filter((u) => site.isProject(u));
  if (opts.newestFirst) urls.reverse();
  report.urlsInSitemap = urls.length;
  const batch = urls.slice(opts.offset ?? 0, (opts.offset ?? 0) + opts.maxPages);
  log(`${urls.length} project URL(s); processing ${batch.length} from offset ${opts.offset ?? 0}`);

  for (const url of batch) {
    if (refusals >= maxRefusals) {
      report.stoppedBy = "refused";
      log(`Stopping: the site refused ${maxRefusals} request(s) in a row (403/429).`);
      break;
    }
    report.pages++;
    const page = await getCached(url, "html", opts.cacheOnly ? Number.MAX_SAFE_INTEGER : PAGE_TTL_MS);
    if (!page && opts.cacheOnly) {
      report.pages--;
      continue;
    }
    if (!page) {
      report.failed++;
      continue;
    }
    const e = extractFor(opts.source, page.body, url);
    if (!e) {
      report.notProject++;
      skip("not a project page (no listing JSON-LD)", url);
      continue;
    }
    const facts = hasMarketFacts(e);
    const extraUseful = !!e.extra && (e.extra.lat != null || e.extra.images.length > 0 || !!e.extra.streetAddress || e.extra.units != null);
    if (!facts && !extraUseful) {
      report.noFacts++;
      skip("no price, configuration or possession on the page", url);
      continue;
    }
    const m = await matchExtract(e);
    if (!m.ok) {
      if (!opts.dryRun && e.extra && (await isUnknownRera(e.reraIds))) {
        await recordNewProject(e);
        report.newProjects++;
      }
      report.unmatched++;
      skip(m.reason, url);
      continue;
    }
    report.matched++;
    if (m.method === "rera_on_page") report.matchedByRera++;
    else report.matchedByName++;
    if (e.priceMin != null) report.withPrice++;
    if (e.configs.some((c) => c.carpetMinSqft != null)) report.withConfigs++;
    if (!opts.dryRun) {
      if (facts) {
        await upsertAutomated(e, m, page.fetchedAt);
        report.stored++;
      } else report.noFacts++;
      if (e.extra) {
        const x = await recordListingExtra(m.projectId, e);
        if (x.pin === "added") report.pinsAdded++;
        report.fieldsFilled += x.filled.length;
      }
    }
    if (report.samples.length < 40) report.samples.push({ url, outcome: `matched ${m.reraId} (${m.method})${e.priceMin ? `, price ${e.priceMin}` : ""}, ${e.configs.length} config(s)` });
  }

  if (!opts.dryRun) {
    await audit(null, null, "market.collect_run", "source", opts.source, {
      source: opts.source, pages: report.pages, fetched: report.fetched, fromCache: report.fromCache, failed: report.failed, matched: report.matched,
      byRera: report.matchedByRera, byName: report.matchedByName, unmatched: report.unmatched, stored: report.stored, withPrice: report.withPrice,
      withConfigs: report.withConfigs, pinsAdded: report.pinsAdded, fieldsFilled: report.fieldsFilled, newProjects: report.newProjects, stoppedBy: report.stoppedBy, requests: fetcher.requests, offset: opts.offset ?? 0,
    });
  }
  return report;
}
