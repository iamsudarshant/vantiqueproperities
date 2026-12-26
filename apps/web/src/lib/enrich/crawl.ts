import "server-only";
import { createHash } from "node:crypto";
import type { ResultSetHeader, RowDataPacket } from "@/lib/pg-compat";
import { pool } from "../db";
import { extractPage } from "./extract";
import { crawlSite, type CrawlReport, type FetcherDeps } from "./fetcher";
import { factsForMatch, matchPage, normName, type CandidateFact } from "./match";
import { saveRobots } from "./sites";

/**
 * Crawl one approved official developer site (bounded) and queue matched facts in fact_candidates.
 * Writes nothing public. Logs the run in enrichment_jobs and audit_log.
 */

export type CrawlSummary = {
  siteId: number;
  report: CrawlReport;
  pagesMatched: number;
  pagesUnmatched: number;
  candidatesNew: number;
  candidatesSeen: number;
  unmatched: { url: string; reason: string }[];
};

export function factHash(f: Pick<CandidateFact, "kind" | "value">, sourceUrl: string): string {
  const canon = JSON.stringify(Object.keys(f.value).sort().map((k) => [k, f.value[k]]));
  return createHash("sha256").update(`${f.kind}|${canon}|${sourceUrl}`).digest("hex");
}

async function developerProjectsByName(siteId: number): Promise<Map<string, number[]>> {
  // Projects of the site's linked promoter entities (directly or via any of their registrations, or the site's group).
  const [rows] = await pool().query<RowDataPacket[]>(
    `SELECT DISTINCT p.id, p.name, r.registered_name
       FROM projects p
       LEFT JOIN rera_registrations r ON r.project_id = p.id
      WHERE p.developer_id IN (SELECT developer_id FROM developer_site_entities WHERE site_id = ?)
         OR r.developer_id IN (SELECT developer_id FROM developer_site_entities WHERE site_id = ?)
         OR (p.developer_group_id IS NOT NULL AND p.developer_group_id = (SELECT group_id FROM developer_sites WHERE id = ?))`,
    [siteId, siteId, siteId],
  );
  const map = new Map<string, Set<number>>();
  for (const r of rows) {
    for (const n of [r.name, r.registered_name]) {
      if (!n) continue;
      const k = normName(String(n));
      if (!k) continue;
      if (!map.has(k)) map.set(k, new Set());
      map.get(k)!.add(Number(r.id));
    }
  }
  return new Map([...map].map(([k, v]) => [k, [...v]]));
}

async function reraToProject(ids: string[]): Promise<Map<string, number>> {
  if (!ids.length) return new Map();
  const [rows] = await pool().query<RowDataPacket[]>(
    "SELECT rera_id, project_id FROM rera_registrations WHERE rera_id IN (?) AND project_id IS NOT NULL",
    [ids],
  );
  return new Map(rows.map((r) => [String(r.rera_id), Number(r.project_id)]));
}

export async function crawlSiteById(
  siteId: number,
  opts: { maxPages?: number; timeBudgetMs?: number; actorId?: number | null; useSitemaps?: boolean } = {},
  deps: FetcherDeps = {},
): Promise<CrawlSummary> {
  const [[site]] = await pool().query<RowDataPacket[]>("SELECT id, url, label, status FROM developer_sites WHERE id = ?", [siteId]);
  if (!site) throw new Error("Site not found.");
  if (site.status !== "approved") throw new Error("Site is disabled.");

  const [[src]] = await pool().query<RowDataPacket[]>("SELECT id FROM sources WHERE code = 'developer_site'");
  if (!src) throw new Error("Source 'developer_site' missing: run npm run db:migrate.");
  const [job] = await pool().query<ResultSetHeader>(
    "INSERT INTO enrichment_jobs (kind, target_type, target_id, status, attempts) VALUES ('developer_site', 'developer_site', ?, 'running', 1)",
    [String(siteId)],
  );

  const byName = await developerProjectsByName(siteId);
  const summary: Omit<CrawlSummary, "report"> = { siteId, pagesMatched: 0, pagesUnmatched: 0, candidatesNew: 0, candidatesSeen: 0, unmatched: [] };
  try {
    const report = await crawlSite(
      String(site.url),
      async ({ finalUrl, html }) => {
        const page = extractPage(html, finalUrl);
        const m = matchPage(page, { reraToProject: await reraToProject(page.reraIds), developerProjectsByName: byName, siteLabel: String(site.label) });
        if (!m.ok) {
          summary.pagesUnmatched++;
          if (summary.unmatched.length < 40) summary.unmatched.push({ url: finalUrl, reason: m.reason });
          return;
        }
        summary.pagesMatched++;
        const retrievedAt = new Date().toISOString().slice(0, 19).replace("T", " ");
        for (const f of factsForMatch(m, page.facts, finalUrl, page.reraEvidence)) {
          summary.candidatesSeen++;
          const [res] = await pool().query<ResultSetHeader>(
            `INSERT IGNORE INTO fact_candidates
               (project_id, site_id, kind, value_json, value_hash, evidence_snippet, source_url, retrieved_at, match_method, matched_rera_id)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              m.projectId, siteId, f.kind, JSON.stringify(f.value), factHash(f, finalUrl), f.evidence.slice(0, 1000), finalUrl.slice(0, 1000),
              retrievedAt, m.method, m.method === "rera_id" ? (f.kind === "rera_link" ? String(f.value.reraId) : m.reraIds[0]) : null,
            ],
          );
          if (res.affectedRows === 1) summary.candidatesNew++;
        }
      },
      { maxPages: opts.maxPages, timeBudgetMs: opts.timeBudgetMs, useSitemaps: opts.useSitemaps },
      deps,
    );
    await saveRobots(siteId, report.robots.allowed, report.robots.crawlDelaySec, report.robots.note);
    const result = { ...summary, report: { ...report, skipped: report.skipped.slice(0, 40) } };
    await pool().query("UPDATE developer_sites SET last_crawled_at = UTC_TIMESTAMP(), last_crawl_json = ? WHERE id = ?", [
      JSON.stringify({
        pagesFetched: report.pagesFetched, requests: report.requests, stoppedBy: report.stoppedBy, robotsAllowed: report.robots.allowed,
        pagesMatched: summary.pagesMatched, pagesUnmatched: summary.pagesUnmatched, candidatesNew: summary.candidatesNew,
      }),
      siteId,
    ]);
    await pool().query("UPDATE enrichment_jobs SET status = 'done', result_json = ? WHERE id = ?", [JSON.stringify(result), job.insertId]);
    await pool().query("INSERT INTO audit_log (actor_id, action, entity_type, entity_id, diff_json) VALUES (?, 'enrichment.crawl', 'developer_site', ?, ?)", [
      opts.actorId ?? null, String(siteId),
      JSON.stringify({ pagesFetched: report.pagesFetched, stoppedBy: report.stoppedBy, candidatesNew: summary.candidatesNew, jobId: job.insertId }),
    ]);
    return result;
  } catch (e) {
    await pool().query("UPDATE enrichment_jobs SET status = 'failed', error = ? WHERE id = ?", [e instanceof Error ? e.message : String(e), job.insertId]);
    throw e;
  }
}
