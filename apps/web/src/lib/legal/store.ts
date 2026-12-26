import "server-only";
/**
 * Legal records (Agent E), database side. See docs/LEGAL_RECORDS.md.
 *
 *   runLegalMatching   legal_source_records × developers → litigation rows (exact = accepted, candidates = pending)
 *                      + legal_checks (per promoter, per source, "last checked").
 *   reviewLegal        approve / reject a pending candidate (editor; audit-logged).
 *   addManualLegal     staff-entered case from a blocked/manual source (editor; source URL required; audit-logged).
 *   getLegalSummary    public read model for <LegalSection>: accepted records only, plus what was checked and when.
 *
 * Human decisions are never overwritten by a re-run: rows with reviewed_by set keep their status, method and confidence.
 */
import type { PoolConnection, RowDataPacket } from "@/lib/pg-compat";
import { Where } from "@/lib/admin-filters";
import { pool, query } from "@/lib/db";
import { audit, inTransaction } from "@/lib/sources/store";
import { FORUMS, type Forum } from "@/lib/sources/litigation-match";
import { IBBI_SOURCES, type IbbiSource } from "./ibbi-parse";
import { buildDevIndex, MATCH_METHOD, matchRecord, type DevRef, type LegalMatch } from "./match";

export { FORUMS, type Forum };

export const FORUM_LABEL: Record<Forum, string> = {
  maharera_complaint: "MahaRERA complaint",
  maharera_appeal: "Maharashtra Real Estate Appellate Tribunal",
  ecourts_district: "District / civil court",
  high_court: "Bombay High Court",
  nclt: "NCLT",
  ibbi: "IBBI",
  consumer_commission: "Consumer commission",
};

/** Default source_registry code for a manually captured case, by forum. */
export const MANUAL_SOURCE_BY_FORUM: Record<Forum, string> = {
  maharera_complaint: "maharera_complaints",
  maharera_appeal: "maharera_tribunal",
  ecourts_district: "ecourts",
  high_court: "bombay_hc",
  nclt: "nclt_ibbi",
  ibbi: "ibbi_public_announcements",
  consumer_commission: "consumer_commission",
};

export const SOURCE_SHORT_NAME: Record<string, string> = {
  ibbi_public_announcements: "IBBI public announcements",
  ibbi_claims: "IBBI claims list",
  ibbi_nclt_orders: "NCLT orders published by IBBI",
  maharera_complaints: "MahaRERA complaints and orders",
  maharera_tribunal: "MahaRERA Appellate Tribunal",
  ecourts: "eCourts (district courts)",
  bombay_hc: "Bombay High Court",
  nclt_ibbi: "NCLT",
  consumer_commission: "Consumer commissions",
  indian_kanoon: "Indian Kanoon",
};

/* ---------------------------------------------------------------- matching run */

export async function loadDevRefs(developerIds?: number[]): Promise<DevRef[]> {
  const where = developerIds?.length ? "WHERE d.id IN (?)" : "";
  const params = developerIds?.length ? [developerIds] : [];
  const [devs, ids] = await Promise.all([
    query<{ id: number; legal_name: string; cin_or_llpin: string | null; promoter_type: string | null }>(
      `SELECT d.id, d.legal_name, d.cin_or_llpin, d.promoter_type FROM developers d ${where}`, params),
    query<{ developer_id: number; value: string }>(
      `SELECT developer_id, value FROM promoter_identifiers WHERE kind IN ('cin','llpin')${developerIds?.length ? " AND developer_id IN (?)" : ""}`, params),
  ]);
  const extra = new Map<number, string[]>();
  for (const i of ids) extra.set(Number(i.developer_id), [...(extra.get(Number(i.developer_id)) ?? []), i.value.toUpperCase()]);
  return devs.map((d) => ({
    id: Number(d.id), legalName: d.legal_name, promoterType: d.promoter_type,
    cins: [...new Set([...(d.cin_or_llpin ? [d.cin_or_llpin.toUpperCase()] : []), ...(extra.get(Number(d.id)) ?? [])])],
  }));
}

export type SourceRecordRow = {
  id: number; source_code: string; forum: Forum; case_type: string; case_no: string | null; subject_name: string; name_key: string; cin: string | null;
  applicant: string | null; record_date: string | null; status_text: string | null; document_url: string | null; list_url: string; fetched_at: string;
  extraction_method: string;
};

export type MatchRunResult = {
  sources: { code: string; completedAt: string | null; records: number; used: boolean }[];
  developers: number;
  recordsMatched: number;
  exact: number;
  review: number;
  inserted: number;
  updated: number;
  keptHumanDecision: number;
  removedStale: number;
  promotersFlagged: number;
  projectsFlagged: number;
  checksWritten: number;
  dryRun: boolean;
};

export function caseLabel(r: SourceRecordRow): string {
  if (r.case_no) return r.case_no.slice(0, 120);
  if (r.source_code === "ibbi_public_announcements") return `IBBI public announcement ${r.record_date ?? "(undated)"}`;
  if (r.source_code === "ibbi_claims") return `IBBI claims list${r.status_text ? ` (${r.status_text})` : ""}`.slice(0, 120);
  return `${FORUM_LABEL[r.forum]} order ${r.record_date ?? "(undated)"}`;
}

function partiesText(r: SourceRecordRow): string {
  return [`Corporate debtor: ${r.subject_name}`, r.applicant ? `Applicant: ${r.applicant}` : null].filter(Boolean).join("; ").slice(0, 1000);
}

type Exec = Pick<PoolConnection, "query">;

/**
 * Upsert automated litigation rows for matches. A row with a human decision (reviewed_by) keeps its status and match; a row an
 * editor corrected in Admin → Projects → [id] (match_method 'manual') also keeps its case details.
 */
export async function upsertMatchRows(exec: Exec, items: { match: LegalMatch; record: SourceRecordRow }[]): Promise<void> {
  if (!items.length) return;
  const values = items.map(({ match: m, record: r }) => [
    null, m.developerId, r.forum, caseLabel(r), r.case_type, r.record_date, partiesText(r), r.status_text?.slice(0, 120) ?? null,
    MATCH_METHOD[m.kind], m.confidence, m.note.slice(0, 500), r.document_url ?? r.list_url, r.source_code, r.fetched_at, r.extraction_method,
    Number(r.id), "automated", m.kind === "review" ? "pending" : "accepted",
  ]);
  await exec.query(
    `INSERT INTO litigation (rera_id, developer_id, forum, case_no, case_type, order_date, parties, status, match_method, match_confidence, match_note,
                             source_url, source_code, fetched_at, extraction_method, legal_record_id, entry_kind, review_status)
     VALUES ?
     ON DUPLICATE KEY UPDATE
       case_no = IF(match_method = 'manual', case_no, VALUES(case_no)), case_type = IF(match_method = 'manual', case_type, VALUES(case_type)),
       order_date = IF(match_method = 'manual', order_date, VALUES(order_date)), parties = IF(match_method = 'manual', parties, VALUES(parties)),
       status = IF(match_method = 'manual', status, VALUES(status)), source_url = IF(match_method = 'manual', source_url, VALUES(source_url)),
       fetched_at = VALUES(fetched_at), extraction_method = VALUES(extraction_method),
       match_method = IF(reviewed_by IS NULL, VALUES(match_method), match_method),
       match_confidence = IF(reviewed_by IS NULL, VALUES(match_confidence), match_confidence),
       match_note = IF(reviewed_by IS NULL, VALUES(match_note), match_note),
       review_status = IF(reviewed_by IS NULL, VALUES(review_status), review_status)`,
    [values],
  );
}

export async function writeLegalCheck(exec: Exec, developerId: number, source: string, checkedAt: string, exact: number, review: number): Promise<void> {
  await exec.query(
    `INSERT INTO legal_checks (developer_id, source_code, checked_at, exact_matches, review_matches) VALUES (?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE checked_at = VALUES(checked_at), exact_matches = VALUES(exact_matches), review_matches = VALUES(review_matches)`,
    [developerId, source, checkedAt, exact, review],
  );
}

/**
 * Match every record of the given (completed) sources to promoters and write litigation + legal_checks.
 * Idempotent; safe to re-run after a new crawl. Only sources with a complete crawl pass are used unless allowPartial.
 */
export async function runLegalMatching(opts: {
  sources?: IbbiSource[];
  developerIds?: number[];
  allowPartial?: boolean;
  dryRun?: boolean;
  actorId?: number | null;
  log?: (s: string) => void;
} = {}): Promise<MatchRunResult> {
  const log = opts.log ?? (() => {});
  const wanted = opts.sources ?? [...IBBI_SOURCES];
  const state = await query<{ code: string; completed_at: string | null; n: number }>(
    `SELECT s.code, c.completed_at, (SELECT COUNT(*) FROM legal_source_records r WHERE r.source_code = s.code) n
       FROM source_registry s LEFT JOIN legal_crawl_state c ON c.source_code = s.code WHERE s.code IN (?)`,
    [wanted],
  );
  const sources = state.map((s) => ({ code: s.code, completedAt: s.completed_at, records: Number(s.n), used: !!(s.completed_at || (opts.allowPartial && Number(s.n) > 0)) }));
  const used = sources.filter((s) => s.used).map((s) => s.code);
  const res: MatchRunResult = {
    sources, developers: 0, recordsMatched: 0, exact: 0, review: 0, inserted: 0, updated: 0, keptHumanDecision: 0, removedStale: 0,
    promotersFlagged: 0, projectsFlagged: 0, checksWritten: 0, dryRun: !!opts.dryRun,
  };
  if (!used.length) {
    log("no source has a complete crawl pass yet (run npm run legal:collect)");
    return res;
  }

  const devs = await loadDevRefs(opts.developerIds);
  res.developers = devs.length;
  const idx = buildDevIndex(devs);
  const records = await query<SourceRecordRow>(
    `SELECT id, source_code, forum, case_type, case_no, subject_name, name_key, cin, applicant, DATE_FORMAT(record_date, '%Y-%m-%d') record_date,
            status_text, document_url, list_url, fetched_at, extraction_method
       FROM legal_source_records WHERE source_code IN (?)`,
    [used],
  );
  log(`matching ${records.length} records from ${used.join(", ")} against ${devs.length} promoters`);
  const byId = new Map(records.map((r) => [Number(r.id), r]));
  const matches: LegalMatch[] = [];
  for (const r of records) {
    const m = matchRecord({ id: Number(r.id), subjectName: r.subject_name, nameKey: r.name_key, cin: r.cin }, idx);
    if (m.length) res.recordsMatched++;
    matches.push(...m);
  }
  res.exact = matches.filter((m) => m.kind !== "review").length;
  res.review = matches.length - res.exact;
  log(`${res.recordsMatched} records matched: ${res.exact} exact (published), ${res.review} review candidates`);

  // Per-promoter checks.
  const perDev = new Map<string, { exact: number; review: number }>();
  for (const m of matches) {
    const k = `${m.developerId}|${byId.get(m.recordId)!.source_code}`;
    const c = perDev.get(k) ?? { exact: 0, review: 0 };
    if (m.kind === "review") c.review++;
    else c.exact++;
    perDev.set(k, c);
  }

  if (opts.dryRun) return res;

  // Existing automated rows in scope, for upsert accounting and stale removal.
  const scopeDev = opts.developerIds?.length ? " AND developer_id IN (?)" : "";
  const existing = await query<{ id: number; legal_record_id: number; developer_id: number; reviewed_by: number | null }>(
    `SELECT id, legal_record_id, developer_id, reviewed_by FROM litigation WHERE entry_kind = 'automated' AND source_code IN (?)${scopeDev}`,
    opts.developerIds?.length ? [used, opts.developerIds] : [used],
  );
  const existingKey = new Map(existing.map((e) => [`${e.legal_record_id}|${e.developer_id}`, e]));
  const fresh = new Set(matches.map((m) => `${m.recordId}|${m.developerId}`));

  const BATCH = 500;
  for (const m of matches) {
    const ex = existingKey.get(`${m.recordId}|${m.developerId}`);
    if (!ex) res.inserted++;
    else if (ex.reviewed_by != null) res.keptHumanDecision++;
    else res.updated++;
  }
  for (let i = 0; i < matches.length; i += BATCH) {
    await upsertMatchRows(pool(), matches.slice(i, i + BATCH).map((m) => ({ match: m, record: byId.get(m.recordId)! })));
  }

  // A record that no longer matches (promoter renamed, record corrected) is removed unless a human decided on it.
  const stale = existing.filter((e) => e.reviewed_by == null && !fresh.has(`${e.legal_record_id}|${e.developer_id}`)).map((e) => Number(e.id));
  for (let i = 0; i < stale.length; i += BATCH) await pool().query("DELETE FROM litigation WHERE id IN (?)", [stale.slice(i, i + BATCH)]);
  res.removedStale = stale.length;

  // legal_checks: every promoter in scope × every source with a complete pass.
  const complete = sources.filter((s) => s.used && s.completedAt);
  const checkRows: unknown[][] = [];
  for (const d of devs) for (const s of complete) {
    const c = perDev.get(`${d.id}|${s.code}`) ?? { exact: 0, review: 0 };
    checkRows.push([d.id, s.code, s.completedAt, c.exact, c.review]);
  }
  for (let i = 0; i < checkRows.length; i += 2000) {
    await pool().query(
      `INSERT INTO legal_checks (developer_id, source_code, checked_at, exact_matches, review_matches) VALUES ?
       ON DUPLICATE KEY UPDATE checked_at = VALUES(checked_at), exact_matches = VALUES(exact_matches), review_matches = VALUES(review_matches)`,
      [checkRows.slice(i, i + 2000)],
    );
  }
  res.checksWritten = checkRows.length;

  const [flag] = await query<{ promoters: number; projects: number }>(
    `SELECT COUNT(DISTINCT l.developer_id) promoters,
            (SELECT COUNT(DISTINCT r.rera_id) FROM rera_registrations r
              WHERE r.developer_id IN (SELECT developer_id FROM litigation WHERE review_status = 'accepted' AND entry_kind = 'automated')
                 OR r.rera_id IN (SELECT pp.rera_id FROM promoter_projects pp JOIN litigation l2 ON l2.developer_id = pp.developer_id
                                   WHERE l2.review_status = 'accepted' AND l2.entry_kind = 'automated')) projects
       FROM litigation l WHERE l.review_status = 'accepted' AND l.entry_kind = 'automated'`,
  );
  res.promotersFlagged = Number(flag?.promoters ?? 0);
  res.projectsFlagged = Number(flag?.projects ?? 0);
  await audit(null, opts.actorId ?? null, "legal.match_run", "litigation", null, { ...res, sources: res.sources });
  return res;
}

/* ---------------------------------------------------------------- review queue */

export type LegalQueueRow = {
  id: number; forum: Forum; sourceCode: string | null; caseNo: string; caseType: string | null; orderDate: string | null; status: string | null;
  parties: string | null; matchMethod: string; matchConfidence: number; matchNote: string | null; sourceUrl: string | null; fetchedAt: string | null;
  developerId: number | null; developerName: string | null; developerSlug: string | null; projects: number; reraId: string | null;
};

/** Optional table filters for the legal queue (absent = previous behaviour). */
export type LegalQueueFilter = {
  q?: string; method?: string | null; forum?: string | null; minConf?: number | null; maxConf?: number | null;
  from?: string | null; to?: string | null; sort?: "confidence" | "order_date" | "fetched" | null; dir?: "asc" | "desc";
};
export const LEGAL_QUEUE_FROM = "litigation l LEFT JOIN developers d ON d.id = l.developer_id";

/** WHERE for the legal queue; shared by the page and the bulk action. */
export function legalQueueWhere(o: { status: string; source?: string | null } & LegalQueueFilter): Where {
  const w = new Where("l.review_status = ?", [o.status]);
  w.addIf(o.source, "l.source_code = ?", o.source);
  w.addIf(o.method, "l.match_method = ?", o.method);
  w.addIf(o.forum, "l.forum = ?", o.forum);
  w.search(["l.case_no", "l.parties", "d.legal_name", "l.rera_id", "l.case_type", "CAST(l.developer_id AS CHAR)"], o.q ?? "");
  w.range("l.match_confidence", o.minConf ?? null, o.maxConf ?? null);
  w.dateRange("l.order_date", o.from ?? null, o.to ?? null);
  return w;
}

export async function listLegalQueue(opts: { status?: "pending" | "accepted" | "rejected"; source?: string | null; page?: number; perPage?: number } & LegalQueueFilter = {}):
  Promise<{ rows: LegalQueueRow[]; total: number }> {
  const status = opts.status ?? "pending";
  const perPage = opts.perPage ?? 50;
  const page = Math.max(1, opts.page ?? 1);
  const wh = legalQueueWhere({ ...opts, status });
  const w = wh.sql;
  const params = wh.params;
  const dir = opts.dir === "asc" ? "ASC" : "DESC";
  const order = opts.sort === "order_date" ? `l.order_date ${dir}, l.id DESC` : opts.sort === "fetched" ? `l.fetched_at ${dir}, l.id DESC`
    : opts.sort === "confidence" ? `l.match_confidence ${dir}, l.id DESC` : "l.match_confidence DESC, l.order_date DESC, l.id DESC";
  const [[{ n }], rows] = await Promise.all([
    query<{ n: number }>(`SELECT COUNT(*) n FROM ${LEGAL_QUEUE_FROM} WHERE ${w}`, params),
    query<RowDataPacket>(
      `SELECT l.id, l.forum, l.source_code, l.case_no, l.case_type, DATE_FORMAT(l.order_date, '%Y-%m-%d') order_date, l.status, l.parties, l.match_method,
              l.match_confidence, l.match_note, l.source_url, DATE_FORMAT(l.fetched_at, '%Y-%m-%d') fetched_at, l.developer_id, d.legal_name, d.slug, l.rera_id,
              (SELECT COUNT(*) FROM rera_registrations r WHERE r.developer_id = l.developer_id) projects
         FROM litigation l LEFT JOIN developers d ON d.id = l.developer_id
        WHERE ${w} ORDER BY ${order} LIMIT ? OFFSET ?`,
      [...params, perPage, (page - 1) * perPage],
    ),
  ]);
  return {
    total: Number(n),
    rows: rows.map((r) => ({
      id: Number(r.id), forum: r.forum, sourceCode: r.source_code, caseNo: r.case_no, caseType: r.case_type, orderDate: r.order_date, status: r.status,
      parties: r.parties, matchMethod: r.match_method, matchConfidence: Number(r.match_confidence), matchNote: r.match_note, sourceUrl: r.source_url,
      fetchedAt: r.fetched_at, developerId: r.developer_id == null ? null : Number(r.developer_id), developerName: r.legal_name, developerSlug: r.slug,
      projects: Number(r.projects), reraId: r.rera_id,
    })),
  };
}

export async function legalCounts(): Promise<{ byStatus: Record<string, number>; bySource: { source: string | null; status: string; n: number }[] }> {
  const rows = await query<{ source_code: string | null; review_status: string; n: number }>(
    "SELECT source_code, review_status, COUNT(*) n FROM litigation GROUP BY source_code, review_status ORDER BY source_code, review_status",
  );
  const byStatus: Record<string, number> = {};
  for (const r of rows) byStatus[r.review_status] = (byStatus[r.review_status] ?? 0) + Number(r.n);
  return { byStatus, bySource: rows.map((r) => ({ source: r.source_code, status: r.review_status, n: Number(r.n) })) };
}

export async function reviewLegal(id: number, decision: "accepted" | "rejected", note: string, actorId: number): Promise<void> {
  const n = note.trim().slice(0, 1000) || null;
  if (decision === "rejected" && !n) throw new Error("Say why the match is wrong (saved with the decision).");
  await inTransaction(async (conn) => {
    const [r] = await conn.query<RowDataPacket[]>("SELECT review_status, match_confidence, developer_id, legal_record_id FROM litigation WHERE id = ? FOR UPDATE", [id]);
    if (!r.length) throw new Error("Record not found.");
    if (r[0].review_status !== "pending") throw new Error("This record was already reviewed.");
    await conn.query("UPDATE litigation SET review_status = ?, reviewed_by = ?, reviewed_at = UTC_TIMESTAMP(), review_note = ? WHERE id = ?", [decision, actorId, n, id]);
    await audit(conn, actorId, decision === "accepted" ? "legal.review_approve" : "legal.review_reject", "litigation", id, {
      from: "pending", to: decision, confidence: Number(r[0].match_confidence), developerId: r[0].developer_id, legalRecordId: r[0].legal_record_id, note: n,
    });
  });
}

/* ---------------------------------------------------------------- manual capture */

export type ManualLegalInput = {
  target: string; // "rera:P51800046272" or "dev:123"
  forum: string;
  caseNo: string;
  caseType?: string;
  status?: string;
  filingDate?: string;
  orderDate?: string;
  nextDate?: string;
  summary: string;
  sourceUrl: string;
};

function parseDateInput(s: string | undefined, label: string): string | null {
  const t = (s ?? "").trim();
  if (!t) return null;
  let m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t);
  let y: number, mo: number, d: number;
  if (m) [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  else {
    m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(t);
    if (!m) throw new Error(`${label} must be YYYY-MM-DD or DD/MM/YYYY.`);
    [d, mo, y] = [Number(m[1]), Number(m[2]), Number(m[3])];
  }
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (y < 1950 || y > 2100 || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) throw new Error(`${label} is not a real date.`);
  return dt.toISOString().slice(0, 10);
}

export function validateManualLegal(input: ManualLegalInput): {
  target: { kind: "rera"; reraId: string } | { kind: "dev"; developerId: number };
  forum: Forum; caseNo: string; caseType: string | null; status: string | null; filingDate: string | null; orderDate: string | null; nextDate: string | null;
  summary: string; sourceUrl: string;
} {
  const t = input.target.trim();
  let target: { kind: "rera"; reraId: string } | { kind: "dev"; developerId: number };
  const rm = /^rera:(P(?:\d{11}|[RMCP]\d{13}))$/i.exec(t);
  const dm = /^dev:(\d{1,12})$/.exec(t);
  if (rm) target = { kind: "rera", reraId: rm[1].toUpperCase() };
  else if (dm) target = { kind: "dev", developerId: Number(dm[1]) };
  else throw new Error("Pick the project or promoter first.");
  if (!(FORUMS as readonly string[]).includes(input.forum)) throw new Error("Choose a forum.");
  const caseNo = input.caseNo.replace(/\s+/g, " ").trim();
  if (!caseNo) throw new Error("Case number is required (as printed on the official record).");
  if (caseNo.length > 120) throw new Error("Case number is too long (120 characters at most).");
  const summary = input.summary.replace(/\s+/g, " ").trim();
  if (summary.length < 10) throw new Error("Add a short neutral summary of what the record states (10–600 characters).");
  if (summary.length > 600) throw new Error("Keep the summary to 600 characters.");
  let url: URL;
  try {
    url = new URL(input.sourceUrl.trim());
  } catch {
    throw new Error("A source URL is required: the official case-status page or order PDF.");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("The source URL must start with http:// or https://.");
  const clean = (s: string | undefined, n: number) => (s ?? "").replace(/\s+/g, " ").trim().slice(0, n) || null;
  return {
    target, forum: input.forum as Forum, caseNo, caseType: clean(input.caseType, 160), status: clean(input.status, 120),
    filingDate: parseDateInput(input.filingDate, "Filing date"), orderDate: parseDateInput(input.orderDate, "Order date"),
    nextDate: parseDateInput(input.nextDate, "Next date"), summary, sourceUrl: url.toString().slice(0, 1000),
  };
}

export async function addManualLegal(input: ManualLegalInput, actorId: number): Promise<{ id: number }> {
  const v = validateManualLegal(input);
  let reraId: string | null = null;
  let developerId: number | null = null;
  if (v.target.kind === "rera") {
    const [r] = await query<{ rera_id: string; developer_id: number | null }>("SELECT rera_id, developer_id FROM rera_registrations WHERE rera_id = ?", [v.target.reraId]);
    if (!r) throw new Error(`${v.target.reraId} is not in the registry.`);
    reraId = r.rera_id;
    developerId = r.developer_id == null ? null : Number(r.developer_id);
  } else {
    const [d] = await query<{ id: number }>("SELECT id FROM developers WHERE id = ?", [v.target.developerId]);
    if (!d) throw new Error("That promoter no longer exists.");
    developerId = Number(d.id);
  }
  return inTransaction(async (conn: PoolConnection) => {
    const [dup] = await conn.query<RowDataPacket[]>(
      "SELECT id FROM litigation WHERE forum = ? AND case_no = ? AND rera_id <=> ? AND developer_id <=> ? LIMIT 1",
      [v.forum, v.caseNo, reraId, developerId],
    );
    if (dup.length) throw new Error(`This case is already recorded (#${dup[0].id}).`);
    const [ins] = await conn.query<import("@/lib/pg-compat").ResultSetHeader>(
      `INSERT INTO litigation (rera_id, developer_id, forum, case_no, case_type, filing_date, order_date, status, summary, next_date, match_method,
                               match_confidence, match_note, source_url, source_code, fetched_at, extraction_method, entry_kind, review_status, reviewed_by, reviewed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'manual', 1.00, 'entered by staff from the official record', ?, ?, UTC_TIMESTAMP(), 'manual', 'manual', 'accepted', ?, UTC_TIMESTAMP())`,
      [reraId, developerId, v.forum, v.caseNo, v.caseType, v.filingDate, v.orderDate, v.status, v.summary, v.nextDate, v.sourceUrl, MANUAL_SOURCE_BY_FORUM[v.forum], actorId],
    );
    const id = Number(ins.insertId);
    await audit(conn, actorId, "legal.manual_add", "litigation", id, { reraId, developerId, forum: v.forum, caseNo: v.caseNo, sourceUrl: v.sourceUrl });
    return { id };
  });
}

/** Picker: projects by RERA ID / name, promoters by name / CIN / #id. */
export async function searchLegalTargets(q: string): Promise<{ target: string; label: string; detail: string }[]> {
  const t = q.trim();
  if (t.length < 2) return [];
  const like = `%${t.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
  const idm = /^#?(\d{1,12})$/.exec(t);
  const [projects, devs] = await Promise.all([
    query<{ rera_id: string; registered_name: string; legal_name: string | null }>(
      `SELECT r.rera_id, r.registered_name, d.legal_name FROM rera_registrations r LEFT JOIN developers d ON d.id = r.developer_id
        WHERE r.rera_id = ? OR r.registered_name LIKE ? ORDER BY r.rera_id = ? DESC, r.registered_name LIMIT 15`,
      [t.toUpperCase(), like, t.toUpperCase()],
    ),
    query<{ id: number; legal_name: string; n: number }>(
      `SELECT d.id, d.legal_name, (SELECT COUNT(*) FROM rera_registrations r WHERE r.developer_id = d.id) n FROM developers d
        WHERE d.legal_name LIKE ? OR d.cin_or_llpin = ? OR d.id = ? ORDER BY d.id = ? DESC, d.legal_name LIMIT 15`,
      [like, t.toUpperCase(), idm ? Number(idm[1]) : -1, idm ? Number(idm[1]) : -1],
    ),
  ]);
  return [
    ...devs.map((d) => ({ target: `dev:${d.id}`, label: d.legal_name, detail: `Promoter #${d.id} · ${Number(d.n)} project(s)` })),
    ...projects.map((p) => ({ target: `rera:${p.rera_id}`, label: p.registered_name, detail: `Project ${p.rera_id}${p.legal_name ? ` · ${p.legal_name}` : ""}` })),
  ];
}

export async function describeTarget(target: string): Promise<string | null> {
  const rm = /^rera:(P\w{11,14})$/i.exec(target);
  if (rm) {
    const [r] = await query<{ rera_id: string; registered_name: string }>("SELECT rera_id, registered_name FROM rera_registrations WHERE rera_id = ?", [rm[1].toUpperCase()]);
    return r ? `Project ${r.rera_id} · ${r.registered_name}` : null;
  }
  const dm = /^dev:(\d{1,12})$/.exec(target);
  if (dm) {
    const [d] = await query<{ legal_name: string }>("SELECT legal_name FROM developers WHERE id = ?", [Number(dm[1])]);
    return d ? `Promoter #${dm[1]} · ${d.legal_name}` : null;
  }
  return null;
}

/* ---------------------------------------------------------------- public read model */

export type PublicLegalRecord = {
  id: number;
  forum: Forum;
  sourceCode: string | null;
  caseNo: string;
  caseType: string | null;
  status: string | null;
  summary: string | null;
  filingDate: string | null;
  orderDate: string | null;
  sourceUrl: string | null;
  fetchedAt: string | null;
  entryKind: string | null;
  basis: "project" | "cin" | "legal_name" | "reviewed" | "manual";
  reraId: string | null;
  developerId: number | null;
  developerName: string | null;
};

export type LegalSummary = {
  records: PublicLegalRecord[];
  /** Sources screened automatically for every promoter in scope, with the oldest "checked" date across them. */
  checked: { code: string; name: string; checkedAt: string }[];
  /** Sources not screened automatically (CAPTCHA, login, licence or manual-only). */
  notAutomated: string[];
  lastChecked: string | null;
};

/** Accepted records for these projects / promoters, and the screening coverage. Never throws on missing tables. */
export async function getLegalSummary(opts: { reraIds?: string[]; developerIds?: number[] }): Promise<LegalSummary> {
  const reraIds = [...new Set((opts.reraIds ?? []).map((s) => s.trim().toUpperCase()).filter(Boolean))];
  const devIds = new Set<number>((opts.developerIds ?? []).filter((n) => Number.isInteger(n) && n > 0));
  if (reraIds.length) {
    const rows = await query<{ developer_id: number | null }>(
      `SELECT developer_id FROM rera_registrations WHERE rera_id IN (?) AND developer_id IS NOT NULL
       UNION SELECT developer_id FROM promoter_projects WHERE rera_id IN (?) AND role = 'promoter'`,
      [reraIds, reraIds],
    );
    for (const r of rows) if (r.developer_id != null) devIds.add(Number(r.developer_id));
  }
  const ids = [...devIds];
  const empty: LegalSummary = { records: [], checked: [], notAutomated: [], lastChecked: null };
  if (!reraIds.length && !ids.length) return empty;

  const cond: string[] = [];
  const params: unknown[] = [];
  if (reraIds.length) {
    cond.push("l.rera_id IN (?)");
    params.push(reraIds);
  }
  if (ids.length) {
    // Project page: the project's own records plus records about its promoter(s). Developer page: everything about the promoter.
    cond.push(reraIds.length ? "(l.rera_id IS NULL AND l.developer_id IN (?))" : "l.developer_id IN (?)");
    params.push(ids);
  }
  const [recs, checks, access] = await Promise.all([
    query<RowDataPacket>(
      `SELECT l.id, l.forum, l.source_code, l.case_no, l.case_type, l.status, l.summary, DATE_FORMAT(l.filing_date, '%Y-%m-%d') filing_date,
              DATE_FORMAT(l.order_date, '%Y-%m-%d') order_date, l.source_url, DATE_FORMAT(COALESCE(l.fetched_at, l.created_at), '%Y-%m-%d') fetched_at,
              l.entry_kind, l.match_method, l.reviewed_by, l.rera_id, l.developer_id, d.legal_name
         FROM litigation l LEFT JOIN developers d ON d.id = l.developer_id
        WHERE l.review_status = 'accepted' AND (${cond.join(" OR ")})
        ORDER BY COALESCE(l.order_date, l.filing_date) DESC, l.id DESC LIMIT 200`,
      params,
    ),
    ids.length
      ? query<{ source_code: string; checked_at: string; n: number }>(
          `SELECT source_code, DATE_FORMAT(MIN(checked_at), '%Y-%m-%d') checked_at, COUNT(*) n FROM legal_checks WHERE developer_id IN (?) GROUP BY source_code`,
          [ids],
        )
      : Promise.resolve([]),
    query<{ code: string; access: string }>("SELECT code, access FROM source_registry WHERE agent = 'E' ORDER BY code"),
  ]);
  const checked = checks
    .filter((c) => Number(c.n) === ids.length)
    .map((c) => ({ code: c.source_code, name: SOURCE_SHORT_NAME[c.source_code] ?? c.source_code, checkedAt: c.checked_at }));
  const notAutomated = access.filter((a) => a.access !== "automated").map((a) => SOURCE_SHORT_NAME[a.code] ?? a.code);
  const lastChecked = checked.length ? checked.map((c) => c.checkedAt).sort()[0] : null;
  return {
    records: recs.map((r) => ({
      id: Number(r.id), forum: r.forum, sourceCode: r.source_code, caseNo: r.case_no, caseType: r.case_type, status: r.status, summary: r.summary,
      filingDate: r.filing_date, orderDate: r.order_date, sourceUrl: r.source_url, fetchedAt: r.fetched_at, entryKind: r.entry_kind,
      basis: r.match_method === "manual" ? "manual" : r.rera_id ? "project" : r.match_method === "cin_or_name_address" ? "cin" : r.match_method === "legal_name" ? "legal_name" : "reviewed",
      reraId: r.rera_id, developerId: r.developer_id == null ? null : Number(r.developer_id), developerName: r.legal_name,
    })),
    checked,
    notAutomated: [...new Set(notAutomated)],
    lastChecked,
  };
}
