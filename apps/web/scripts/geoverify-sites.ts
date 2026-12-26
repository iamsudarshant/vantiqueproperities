/**
 * Coordinates from official developer websites (independent of OpenStreetMap). See docs/GEOVERIFY.md.
 *
 *   npx tsx --conditions=react-server --env-file=.env.local scripts/geoverify-sites.ts
 *       [--max-pages=30] [--minutes=20] [--site=https://www.example.com/]... [--analyse-only]
 *
 * Per site: robots.txt is checked first (and on every redirect hop) by the enrichment PoliteFetcher; ≥ 5 s between
 * requests to one host (more if Crawl-delay asks); at most --max-pages NEW pages per site per run (default 30, the
 * enrichment policy cap). Sites are crawled concurrently (one request at a time per host). Only the analysis of each
 * page (RERA IDs, coordinates, retrieval time) is cached — not the page text — in data/raw/geoverify/sites/<host>/,
 * so a re-run continues with pages not yet seen. --analyse-only rebuilds the observations from the cache.
 *
 * Output: data/raw/geoverify/site-observations.json (read by geoverify-run.ts) and sites/robots-log.json.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { RowDataPacket } from "../src/lib/pg-compat";
import { pool } from "../src/lib/db";
import { canonicalUrl, extractLinks, extractSitemapLocs, looksLikeProjectPath, PoliteFetcher, sameSite, siteHost } from "../src/lib/enrich/fetcher";
import { isKnownCentroid } from "../src/lib/geoverify/coords";
import { GEOVERIFY_DIR, SITE_CACHE_DIR } from "../src/lib/geoverify/paths";
import { analyzePage, isAllowedSeed, SEED_SITES, siteObservations, urlPriority, type SitePage } from "../src/lib/geoverify/sites";

function arg(name: string): string | undefined {
  return process.argv.find((x) => x.startsWith(`--${name}=`))?.slice(name.length + 3);
}
const args = (name: string) => process.argv.filter((x) => x.startsWith(`--${name}=`)).map((x) => x.slice(name.length + 3));

type CachedPage = { url: string; finalUrl: string; retrievedAt: string; reraIds: string[]; coords: ReturnType<typeof analyzePage>["coords"] };

const hash = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 24);

async function crawlOne(start: string, maxPages: number, deadline: number, reraKnown: Set<string>) {
  const host = siteHost(start);
  const dir = path.join(SITE_CACHE_DIR, host);
  mkdirSync(dir, { recursive: true });
  const f = new PoliteFetcher();
  const robots = await f.checkRobots(start);
  const log = { site: start, robotsStatus: robots.status, allowed: robots.allowed, note: robots.note, crawlDelaySec: robots.crawlDelaySec, newPages: 0, requests: 0, checkedAt: new Date().toISOString() };
  if (!robots.allowed) return log;

  const cached = (u: string) => existsSync(path.join(dir, `${hash(u)}.json`));
  const queue: string[] = [];
  const seen = new Set<string>();
  const push = (u: string | null) => {
    if (!u || seen.has(u) || !sameSite(u, start)) return;
    if (u !== start && !looksLikeProjectPath(new URL(u).pathname) && urlPriority(u) !== 0) return;
    if (urlPriority(u) >= 3) return; // other cities
    seen.add(u);
    queue.push(u);
  };
  // Sitemaps (≤ 3 documents, as the enrichment crawler).
  const sm = robots.policy.sitemaps.map((s) => canonicalUrl(s)).filter((s): s is string => !!s && sameSite(s, start));
  for (let docs = 0; sm.length && docs < 3 && Date.now() < deadline; docs++) {
    const r = await f.get(sm.shift()!, "xml");
    if (!r.ok) continue;
    for (const loc of extractSitemapLocs(r.body)) {
      const c = canonicalUrl(loc);
      if (!c) continue;
      if (/\.xml$/i.test(new URL(c).pathname)) sm.push(c);
      else push(c);
    }
  }
  const save = (u: string, finalUrl: string, html: string) => {
    const a = analyzePage(html);
    const page: CachedPage = { url: u, finalUrl, retrievedAt: new Date().toISOString(), reraIds: a.reraIds.filter((id) => reraKnown.has(id)), coords: a.coords };
    writeFileSync(path.join(dir, `${hash(u)}.json`), JSON.stringify(page));
  };
  // The start page is always fetched (it only seeds links; cheap and keeps link discovery fresh).
  const home = await f.get(start, "html");
  if (home.ok) for (const l of extractLinks(home.body, home.finalUrl)) push(l);
  while (log.newPages < maxPages && Date.now() < deadline) {
    queue.sort((a, b) => urlPriority(a) - urlPriority(b));
    const u = queue.find((x) => !cached(x));
    if (!u) break;
    queue.splice(queue.indexOf(u), 1);
    const r = await f.get(u, "html");
    if (!r.ok) {
      writeFileSync(path.join(dir, `${hash(u)}.json`), JSON.stringify({ url: u, finalUrl: u, retrievedAt: new Date().toISOString(), reraIds: [], coords: [], error: r.reason }));
      continue;
    }
    save(u, r.finalUrl, r.body);
    log.newPages++;
    for (const l of extractLinks(r.body, r.finalUrl)) push(l);
  }
  log.requests = f.requests;
  return log;
}

async function main() {
  const maxPages = Math.min(30, Number(arg("max-pages") ?? 30));
  const minutes = Number(arg("minutes") ?? 20);
  const analyseOnly = process.argv.includes("--analyse-only");
  const extra = args("site").map((u) => ({ url: u, label: u }));
  const sites = [...SEED_SITES, ...extra].filter((s) => isAllowedSeed(s.url));

  const [regs] = await pool().query<RowDataPacket[]>("SELECT rera_id, project_id FROM rera_registrations WHERE project_id IS NOT NULL");
  const projectByRera = new Map(regs.map((r) => [String(r.rera_id), Number(r.project_id)]));
  const reraByProject = new Map<number, string[]>();
  for (const [id, pid] of projectByRera) reraByProject.set(pid, [...(reraByProject.get(pid) ?? []), id]);

  mkdirSync(SITE_CACHE_DIR, { recursive: true });
  if (!analyseOnly) {
    const deadline = Date.now() + minutes * 60_000;
    const logs = await Promise.all(
      sites.map((s) =>
        crawlOne(s.url, maxPages, deadline, new Set(projectByRera.keys())).catch((e) => ({ site: s.url, error: e instanceof Error ? e.message : String(e) })),
      ),
    );
    const logFile = path.join(SITE_CACHE_DIR, "robots-log.json");
    const prev = existsSync(logFile) ? (JSON.parse(readFileSync(logFile, "utf8")) as unknown[]) : [];
    writeFileSync(logFile, JSON.stringify([...prev, ...logs], null, 1));
    for (const l of logs) console.log(JSON.stringify(l));
  }

  // Rebuild observations from every cached page.
  const all = [];
  let pages = 0, pagesWithRera = 0, pagesWithCoords = 0;
  for (const host of readdirSync(SITE_CACHE_DIR, { withFileTypes: true }).filter((d) => d.isDirectory())) {
    const dir = path.join(SITE_CACHE_DIR, host.name);
    const sitePages: SitePage[] = readdirSync(dir).map((f) => {
      const c = JSON.parse(readFileSync(path.join(dir, f), "utf8")) as CachedPage;
      pages++;
      const ids = [...new Set(c.reraIds.map((r) => projectByRera.get(r)).filter((x): x is number => x != null))];
      if (ids.length) pagesWithRera++;
      if (c.coords.length) pagesWithCoords++;
      // Re-apply the current coarse rule to cached points (rules can tighten after a crawl).
      const decimals = (x: number) => (String(x).split(".")[1] ?? "").length;
      const coords = c.coords.map((x) => ({ ...x, coarse: x.coarse || Math.min(decimals(x.lat), decimals(x.lng)) < 5 || isKnownCentroid(x.lat, x.lng) }));
      return { url: c.finalUrl ?? c.url, projectIds: ids, coords, retrievedAt: c.retrievedAt };
    });
    all.push(...siteObservations(sitePages, reraByProject));
  }
  writeFileSync(path.join(GEOVERIFY_DIR, "site-observations.json"), JSON.stringify(all, null, 1));
  console.log(JSON.stringify({ sites: sites.length, cachedPages: pages, pagesWithKnownRera: pagesWithRera, pagesWithCoords, observations: all.length }, null, 2));
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => pool().end());
