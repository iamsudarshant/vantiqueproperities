import "server-only";
/**
 * Polite, resumable crawl of the three public IBBI list pages into `legal_source_records`.
 *
 *   - Every request goes through PipelineFetcher (robots.txt honoured on every hop; generic User-Agent; no cookies,
 *     forms or logins; CAPTCHA/login pages detected and the crawl stopped) over the SSRF-safe fetch
 *     (src/lib/net/ssrf.ts), with at least 3 s (+ up to 1 s jitter) between request starts on ibbi.gov.in and one
 *     request in flight.
 *   - Pages are cached under data/raw/legal/<source>/ (gitignored) so an interrupted run resumes without re-fetching.
 *   - The page cursor lives in `legal_crawl_state`; `completed_at` is set only after a COMPLETE pass. The "as of" date
 *     shown to the public is that completion time, never a partial run.
 */
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { RowDataPacket } from "@/lib/pg-compat";
import { pool } from "@/lib/db";
import { publicOnlyFetch } from "@/lib/net/ssrf";
import { DomainLimiter, PipelineFetcher, detectBlock } from "@/lib/pipeline/limiter";
import { dataDir } from "@/lib/pipeline/paths";
import { IBBI_PARSER_VERSION, ibbiListUrl, parseIbbiPage, type IbbiSource, type LegalRecord } from "./ibbi-parse";

export const LEGAL_MIN_INTERVAL_MS = 3_000;

export function legalFetcher(): PipelineFetcher {
  const limiter = new DomainLimiter({ minIntervalMs: LEGAL_MIN_INTERVAL_MS, jitterMs: 1_000, maxConcurrent: 1 });
  return new PipelineFetcher({ limiter, fetchImpl: publicOnlyFetch(), timeoutMs: 60_000, maxBytes: 5 * 1024 * 1024 });
}

const cacheDir = (source: IbbiSource) => path.join(dataDir(), "raw", "legal", source);

type CrawlState = { nextPage: number; totalPages: number | null; runStartedAt: string | null; completedAt: string | null; recordsSeen: number };

async function loadState(source: IbbiSource): Promise<CrawlState> {
  const [rows] = await pool().query<RowDataPacket[]>(
    "SELECT next_page, total_pages, run_started_at, completed_at, records_seen FROM legal_crawl_state WHERE source_code = ?",
    [source],
  );
  if (!rows.length) return { nextPage: 1, totalPages: null, runStartedAt: null, completedAt: null, recordsSeen: 0 };
  const r = rows[0];
  return { nextPage: Number(r.next_page), totalPages: r.total_pages == null ? null : Number(r.total_pages), runStartedAt: r.run_started_at, completedAt: r.completed_at, recordsSeen: Number(r.records_seen) };
}

async function saveState(source: IbbiSource, s: Partial<CrawlState> & { lastError?: string | null; complete?: boolean }) {
  await pool().query("INSERT IGNORE INTO legal_crawl_state (source_code) VALUES (?)", [source]);
  await pool().query(
    `UPDATE legal_crawl_state SET next_page = COALESCE(?, next_page), total_pages = COALESCE(?, total_pages), run_started_at = COALESCE(?, run_started_at),
            records_seen = COALESCE(?, records_seen), completed_at = IF(?, UTC_TIMESTAMP(), completed_at), last_error = ?
      WHERE source_code = ?`,
    [s.nextPage ?? null, s.totalPages ?? null, s.runStartedAt ?? null, s.recordsSeen ?? null, s.complete ? 1 : 0, s.lastError ?? null, source],
  );
}

/** Upsert parsed records; returns the number written. */
export async function upsertRecords(records: LegalRecord[], fetchedAt: Date): Promise<number> {
  if (!records.length) return 0;
  const ts = fetchedAt.toISOString().slice(0, 19).replace("T", " ");
  const values = records.map((r) => [
    r.source, r.recordKey, r.forum, r.caseType, r.caseNo, r.subjectName, r.nameKey, r.cin, r.applicant, r.recordDate, r.lastDate, r.statusText,
    r.documentUrl, r.listUrl, ts, "html", IBBI_PARSER_VERSION,
  ]);
  await pool().query(
    `INSERT INTO legal_source_records (source_code, record_key, forum, case_type, case_no, subject_name, name_key, cin, applicant, record_date,
                                       last_date, status_text, document_url, list_url, fetched_at, extraction_method, parser_version)
     VALUES ?
     ON DUPLICATE KEY UPDATE forum = VALUES(forum), case_type = VALUES(case_type), case_no = VALUES(case_no), subject_name = VALUES(subject_name),
       name_key = VALUES(name_key), cin = VALUES(cin), applicant = VALUES(applicant), record_date = VALUES(record_date), last_date = VALUES(last_date),
       status_text = VALUES(status_text), document_url = VALUES(document_url), list_url = VALUES(list_url), fetched_at = VALUES(fetched_at),
       parser_version = VALUES(parser_version)`,
    [values],
  );
  return records.length;
}

export type CollectOptions = {
  /** Start a new pass even if the last one is recent. */
  fresh?: boolean;
  /** A completed pass younger than this is not repeated (default 7 days). */
  maxAgeDays?: number;
  maxPages?: number;
  maxMinutes?: number;
  /** Re-use cached pages younger than this (default 24 h). */
  cacheHours?: number;
  fetcher?: PipelineFetcher;
  log?: (s: string) => void;
};

export type CollectResult = {
  source: IbbiSource;
  status: "complete" | "partial" | "up_to_date" | "blocked" | "failed";
  pagesFetched: number;
  pagesFromCache: number;
  records: number;
  skipped: Record<string, number>;
  nextPage: number;
  totalPages: number | null;
  note: string;
};

async function getPage(source: IbbiSource, page: number, fetcher: PipelineFetcher, cacheHours: number, notOlderThan: Date | null):
  Promise<{ html: string; fetchedAt: Date; cached: boolean } | { error: string; blocked?: boolean }> {
  const dir = cacheDir(source);
  const file = path.join(dir, `p${String(page).padStart(4, "0")}.html`);
  try {
    const st = await stat(file);
    const fresh = Date.now() - st.mtimeMs < cacheHours * 3_600_000 && (!notOlderThan || st.mtime >= notOlderThan);
    if (fresh) return { html: await readFile(file, "utf8"), fetchedAt: st.mtime, cached: true };
  } catch {
    /* not cached */
  }
  const res = await fetcher.get(ibbiListUrl(source, page), { accept: "text/html,application/xhtml+xml" });
  if (!res.ok) return { error: `${res.errorCode}: ${res.reason}`, blocked: res.errorCode === "robots_disallowed" };
  const html = res.text();
  const block = detectBlock(html);
  if (block) return { error: `${block} page shown at ${res.finalUrl}`, blocked: true };
  await mkdir(dir, { recursive: true });
  await writeFile(file, html, "utf8");
  return { html, fetchedAt: res.fetchedAt, cached: false };
}

/** Crawl one IBBI list (resumable). */
export async function collectSource(source: IbbiSource, opts: CollectOptions = {}): Promise<CollectResult> {
  const log = opts.log ?? (() => {});
  const fetcher = opts.fetcher ?? legalFetcher();
  const maxAgeMs = (opts.maxAgeDays ?? 7) * 86_400_000;
  const deadline = opts.maxMinutes ? Date.now() + opts.maxMinutes * 60_000 : Infinity;
  const res: CollectResult = { source, status: "partial", pagesFetched: 0, pagesFromCache: 0, records: 0, skipped: {}, nextPage: 1, totalPages: null, note: "" };

  let st = await loadState(source);
  const inRun = st.runStartedAt != null && (st.completedAt == null || st.completedAt < st.runStartedAt);
  if (!inRun) {
    if (!opts.fresh && st.completedAt && Date.now() - Date.parse(`${st.completedAt.replace(" ", "T")}Z`) < maxAgeMs) {
      return { ...res, status: "up_to_date", nextPage: st.nextPage, totalPages: st.totalPages, note: `last complete pass ${st.completedAt} UTC` };
    }
    const now = new Date().toISOString().slice(0, 19).replace("T", " ");
    await saveState(source, { nextPage: 1, runStartedAt: now, recordsSeen: 0, lastError: null });
    st = await loadState(source);
    log(`${source}: new pass started ${now} UTC`);
  } else log(`${source}: resuming at page ${st.nextPage}${st.totalPages ? ` of ${st.totalPages}` : ""}`);

  const runStart = st.runStartedAt ? new Date(`${st.runStartedAt.replace(" ", "T")}Z`) : null;
  let page = st.nextPage;
  let total = st.totalPages;
  let seen = st.recordsSeen;
  let pagesThisRun = 0;
  for (;;) {
    if (total != null && page > total) break;
    if (opts.maxPages != null && pagesThisRun >= opts.maxPages) break;
    if (Date.now() > deadline) break;
    const got = await getPage(source, page, fetcher, opts.cacheHours ?? 24, runStart);
    if ("error" in got) {
      await saveState(source, { nextPage: page, lastError: got.error.slice(0, 500) });
      return { ...res, status: got.blocked ? "blocked" : "failed", nextPage: page, totalPages: total, note: got.error };
    }
    if (got.cached) res.pagesFromCache++;
    else res.pagesFetched++;
    pagesThisRun++;
    const parsed = parseIbbiPage(source, got.html, ibbiListUrl(source, page));
    if (parsed.lastPage != null && (total == null || parsed.lastPage > total)) total = parsed.lastPage;
    if (total == null) total = page;
    if (parsed.rowCount === 0) {
      if (page <= total && page > 1 && page === total) break; // the last page can be empty after deletions
      const msg = `page ${page}: no table rows (layout change or empty list)`;
      await saveState(source, { nextPage: page, totalPages: total, lastError: msg });
      return { ...res, status: "failed", nextPage: page, totalPages: total, note: msg };
    }
    for (const s of parsed.skipped) res.skipped[s.reason] = (res.skipped[s.reason] ?? 0) + 1;
    res.records += await upsertRecords(parsed.records, got.fetchedAt);
    seen += parsed.rowCount;
    page++;
    await saveState(source, { nextPage: page, totalPages: total, recordsSeen: seen, lastError: null });
    if (pagesThisRun % 10 === 0) log(`${source}: page ${page - 1}/${total} · ${res.records} records this run`);
  }
  res.nextPage = page;
  res.totalPages = total;
  if (total != null && page > total) {
    // Lists sorted newest-first shift while we crawl: re-read the first pages so nothing that arrived mid-run is missed.
    if (source !== "ibbi_public_announcements") {
      for (let p = 1; p <= Math.min(3, total); p++) {
        const got = await getPage(source, p, fetcher, 0, null);
        if ("error" in got) break;
        res.pagesFetched++;
        res.records += await upsertRecords(parseIbbiPage(source, got.html, ibbiListUrl(source, p)).records, got.fetchedAt);
      }
    }
    await saveState(source, { nextPage: page, totalPages: total, complete: true, lastError: null });
    res.status = "complete";
    res.note = `complete pass: ${seen} rows seen`;
  } else res.note = `stopped at page ${page} of ${total ?? "?"} (resume with the same command)`;
  return res;
}

/** Freshness of each source's last complete pass (UTC). */
export async function snapshotState(): Promise<Record<string, { completedAt: string | null; records: number }>> {
  const [rows] = await pool().query<RowDataPacket[]>(
    `SELECT s.code, c.completed_at, (SELECT COUNT(*) FROM legal_source_records r WHERE r.source_code = s.code) n
       FROM source_registry s LEFT JOIN legal_crawl_state c ON c.source_code = s.code WHERE s.code LIKE 'ibbi\\_%'`,
  );
  return Object.fromEntries(rows.map((r) => [r.code as string, { completedAt: (r.completed_at as string | null) ?? null, records: Number(r.n) }]));
}
