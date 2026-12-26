import "server-only";
/**
 * Agent E — litigation import, manual entry and review (DB side). Matching rules live in ./litigation-match (pure).
 * Sources: eCourts and the Bombay High Court are CAPTCHA-gated (blocked_captcha); NCLT/IBBI, consumer commissions and
 * MahaRERA complaints are manual_only. Nothing here fetches them: rows arrive as a CSV prepared by a person or a
 * licensed legal-data provider, or through the manual form. Judgment text is never stored, only a link.
 */
import type { PoolConnection, RowDataPacket } from "@/lib/pg-compat";
import { Where } from "../admin-filters";
import { query } from "../db";
import { parseDate, parseHttpUrl, parseReraId, cleanText } from "./csv";
import {
  buildMatchIndex, matchLitigation, parseForum, REVIEW_THRESHOLD, type DeveloperRef, type Forum, type MatchIndex, type RegistrationRef,
} from "./litigation-match";
import { prepareLitigationRows, type LitigationRow, type RowError } from "./parsers";
import { normCompany, looksLikeOrganisation, normPerson } from "./similarity";
import { audit, inTransaction } from "./store";

export async function loadMatchIndex(): Promise<MatchIndex> {
  const [regs, devs, dirs] = await Promise.all([
    query<{ rera_id: string; developer_id: number | null }>("SELECT rera_id, developer_id FROM rera_registrations"),
    query<{ id: number; legal_name: string; cin_or_llpin: string | null; registered_address: string | null; promoter_type: string | null }>(
      "SELECT id, legal_name, cin_or_llpin, registered_address, promoter_type FROM developers",
    ),
    query<{ developer_id: number; name: string }>(
      "SELECT pd.developer_id, d.name FROM promoter_directors pd JOIN directors d ON d.din = pd.din WHERE pd.ceased_on IS NULL",
    ),
  ]);
  const dirMap = new Map<number, string[]>();
  for (const d of dirs) dirMap.set(Number(d.developer_id), [...(dirMap.get(Number(d.developer_id)) ?? []), d.name]);
  const registrations: RegistrationRef[] = regs.map((r) => ({ reraId: r.rera_id, developerId: r.developer_id == null ? null : Number(r.developer_id) }));
  const developers: DeveloperRef[] = devs.map((d) => ({
    id: Number(d.id), legalName: d.legal_name, cin: d.cin_or_llpin, registeredAddress: d.registered_address, promoterType: d.promoter_type,
    directors: dirMap.get(Number(d.id)) ?? [],
  }));
  return buildMatchIndex(registrations, developers);
}

export type LitigationPreviewRow = {
  rowNum: number;
  forum: Forum;
  caseNo: string;
  reraId: string | null;
  developerId: number | null;
  developerName: string | null;
  method: string;
  confidence: number;
  reviewStatus: "pending" | "accepted";
  notes: string[];
};

export type LitigationImportResult = {
  dryRun: boolean;
  totalRows: number;
  matched: number;
  accepted: number;
  pending: number;
  inserted: number;
  updated: number;
  keptReview: number;
  unmatched: { rowNum: number; caseNo: string; reason: string }[];
  errors: RowError[];
  ignoredColumns: string[];
  preview: LitigationPreviewRow[];
};

type Target = { reraId: string | null; developerId: number | null };

/** Insert or update one litigation row. Human review decisions are kept unless the match target changed. */
async function upsertLitigation(
  conn: PoolConnection,
  row: Omit<LitigationRow, "rowNum" | "promoterName" | "cin" | "address">,
  t: Target,
  m: { method: string; confidence: number; reviewStatus: "pending" | "accepted"; entryKind: "csv_import" | "manual"; reviewedBy?: number | null },
): Promise<"inserted" | "updated" | "kept"> {
  const [ex] = await conn.query<RowDataPacket[]>(
    "SELECT id, reviewed_by FROM litigation WHERE forum = ? AND case_no = ? AND rera_id <=> ? AND developer_id <=> ? LIMIT 1",
    [row.forum, row.caseNo, t.reraId, t.developerId],
  );
  const fields = [row.filingDate, row.parties, row.status, row.nextDate, row.sourceUrl];
  if (ex.length) {
    const humanReviewed = ex[0].reviewed_by != null && m.entryKind === "csv_import";
    await conn.query(
      `UPDATE litigation SET filing_date = ?, parties = ?, status = ?, next_date = ?, source_url = ?,
              match_method = ?, match_confidence = ?${humanReviewed ? "" : ", review_status = ?, reviewed_by = ?, reviewed_at = IF(? IS NULL, NULL, UTC_TIMESTAMP())"}
        WHERE id = ?`,
      humanReviewed
        ? [...fields, m.method, m.confidence, ex[0].id]
        : [...fields, m.method, m.confidence, m.reviewStatus, m.reviewedBy ?? null, m.reviewedBy ?? null, ex[0].id],
    );
    return humanReviewed ? "kept" : "updated";
  }
  await conn.query(
    `INSERT INTO litigation (rera_id, developer_id, forum, case_no, filing_date, parties, status, next_date, match_method, match_confidence,
                             source_url, entry_kind, review_status, reviewed_by, reviewed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, IF(? IS NULL, NULL, UTC_TIMESTAMP()))`,
    [t.reraId, t.developerId, row.forum, row.caseNo, ...fields.slice(0, 4), m.method, m.confidence, row.sourceUrl, m.entryKind, m.reviewStatus,
      m.reviewedBy ?? null, m.reviewedBy ?? null],
  );
  return "inserted";
}

/**
 * Import a litigation CSV: validate, match every row (spec confidence rules) and, unless dryRun, upsert `litigation`.
 * Rows below 0.7 are stored as review_status = 'pending'; unmatched rows are reported, never stored.
 */
export async function importLitigationCsv(
  text: string,
  opts: { dryRun: boolean; actorId: number | null; fileName?: string; index?: MatchIndex },
): Promise<LitigationImportResult> {
  const { rows, errors, ignoredColumns } = prepareLitigationRows(text);
  const index = opts.index ?? (await loadMatchIndex());
  const res: LitigationImportResult = {
    dryRun: opts.dryRun, totalRows: rows.length + errors.length, matched: 0, accepted: 0, pending: 0, inserted: 0, updated: 0, keptReview: 0,
    unmatched: [], errors, ignoredColumns, preview: [],
  };
  const planned: { row: LitigationRow; t: Target; m: { method: string; confidence: number; reviewStatus: "pending" | "accepted" } }[] = [];
  for (const row of rows) {
    const m = matchLitigation({ forum: row.forum, reraId: row.reraId, promoterName: row.promoterName, cin: row.cin, address: row.address, parties: row.parties }, index);
    if (!m.matched) {
      res.unmatched.push({ rowNum: row.rowNum, caseNo: row.caseNo, reason: m.reason });
      continue;
    }
    res.matched++;
    if (m.reviewStatus === "accepted") res.accepted++;
    else res.pending++;
    planned.push({ row, t: { reraId: m.reraId, developerId: m.developerId }, m });
    if (res.preview.length < 200) {
      res.preview.push({
        rowNum: row.rowNum, forum: row.forum, caseNo: row.caseNo, reraId: m.reraId, developerId: m.developerId,
        developerName: m.developerId != null ? (index.byId.get(m.developerId)?.legalName ?? null) : null,
        method: m.method, confidence: m.confidence, reviewStatus: m.reviewStatus, notes: m.notes,
      });
    }
  }
  if (opts.dryRun) return res;

  await inTransaction(async (conn) => {
    for (const p of planned) {
      const r = await upsertLitigation(conn, p.row, p.t, { ...p.m, entryKind: "csv_import" });
      if (r === "inserted") res.inserted++;
      else if (r === "updated") res.updated++;
      else res.keptReview++;
    }
    await audit(conn, opts.actorId, "sources.litigation_import", "litigation", null, {
      file: opts.fileName ?? null, rows: res.totalRows, matched: res.matched, accepted: res.accepted, pending: res.pending,
      inserted: res.inserted, updated: res.updated, keptReview: res.keptReview, unmatched: res.unmatched.length, errors: errors.length,
    });
  });
  return res;
}

export type ManualLitigationInput = {
  forum: string;
  caseNo: string;
  filingDate?: string;
  parties?: string;
  status?: string;
  nextDate?: string;
  sourceUrl?: string;
  /** RERA ID, developer id ("#123"), CIN/LLPIN, or exact promoter legal name. */
  target: string;
};

/** Resolve a manual-entry target to a registration and/or promoter. Never resolves a person's name alone. */
export async function resolveTarget(target: string, index?: MatchIndex): Promise<Target & { label: string }> {
  const t = target.trim();
  if (!t) throw new Error("Give the project's RERA ID or the promoter (legal name, CIN or developer id).");
  const rera = parseReraId(t);
  if (rera) {
    const [r] = await query<{ rera_id: string; developer_id: number | null; registered_name: string }>(
      "SELECT rera_id, developer_id, registered_name FROM rera_registrations WHERE rera_id = ?",
      [rera],
    );
    if (!r) throw new Error(`${rera} is not in the registry.`);
    return { reraId: r.rera_id, developerId: r.developer_id == null ? null : Number(r.developer_id), label: `${r.rera_id} ${r.registered_name}` };
  }
  const idm = t.match(/^#?(\d{1,12})$/);
  if (idm) {
    const [d] = await query<{ id: number; legal_name: string }>("SELECT id, legal_name FROM developers WHERE id = ?", [Number(idm[1])]);
    if (!d) throw new Error(`No promoter with id ${idm[1]}.`);
    return { reraId: null, developerId: Number(d.id), label: d.legal_name };
  }
  const idx = index ?? (await loadMatchIndex());
  const byCin = idx.byCin.get(t.toUpperCase());
  if (byCin) return { reraId: null, developerId: byCin.id, label: byCin.legalName };
  const norm = normCompany(t);
  if (!looksLikeOrganisation(norm) && idx.directorNames.has(normPerson(t))) {
    throw new Error("That is a company director's name. Litigation is never recorded against a person's name alone: give the company.");
  }
  const exact = idx.byNorm.get(norm) ?? [];
  if (exact.length === 1) return { reraId: null, developerId: exact[0].id, label: exact[0].legalName };
  if (exact.length > 1) throw new Error(`${exact.length} promoters share that name; use the developer id (#id) or a RERA ID.`);
  throw new Error("No promoter with exactly that legal name. Use a RERA ID, CIN or developer id (#id).");
}

/** Editor-entered case: match_method 'manual', confidence 1.0, accepted by the entering editor. */
export async function addManualLitigation(input: ManualLitigationInput, actorId: number): Promise<{ id: number; label: string }> {
  const forum = parseForum(input.forum);
  if (!forum) throw new Error("Choose a forum.");
  const caseNo = cleanText(input.caseNo, 120);
  if (!caseNo) throw new Error("Case number is required.");
  const filingDate = parseDate(input.filingDate);
  const nextDate = parseDate(input.nextDate);
  if (filingDate === undefined || nextDate === undefined) throw new Error("Dates must be YYYY-MM-DD or DD/MM/YYYY.");
  const sourceUrl = parseHttpUrl(input.sourceUrl);
  if (sourceUrl === undefined) throw new Error("Source link must be an http(s) URL.");
  if (!sourceUrl) throw new Error("A source link (the case status page or order PDF on the official site) is required.");
  const t = await resolveTarget(input.target);
  const row = { forum, caseNo, filingDate, nextDate, sourceUrl, reraId: t.reraId, parties: cleanText(input.parties, 1000), status: cleanText(input.status, 120) };
  return inTransaction(async (conn) => {
    await upsertLitigation(conn, row, t, { method: "manual", confidence: 1, reviewStatus: "accepted", entryKind: "manual", reviewedBy: actorId });
    const [r] = await conn.query<RowDataPacket[]>(
      "SELECT id FROM litigation WHERE forum = ? AND case_no = ? AND rera_id <=> ? AND developer_id <=> ? LIMIT 1",
      [forum, caseNo, t.reraId, t.developerId],
    );
    const id = Number(r[0].id);
    await audit(conn, actorId, "sources.litigation_manual", "litigation", id, { forum, caseNo, reraId: t.reraId, developerId: t.developerId, sourceUrl });
    return { id, label: t.label };
  });
}

/* ---------------------------------------------------------------- Review queue */

export type PendingLitigation = {
  id: number; forum: string; caseNo: string; filingDate: string | null; parties: string | null; status: string | null; nextDate: string | null;
  sourceUrl: string | null; matchMethod: string; matchConfidence: number; reraId: string | null; projectName: string | null;
  developerId: number | null; developerName: string | null; createdAt: string;
};

/** Optional table filters for the pending-litigation queue (absent = previous behaviour). */
export type PendingLitigationFilter = {
  q?: string; method?: string | null; forum?: string | null; minConf?: number | null; maxConf?: number | null; from?: string | null; to?: string | null;
};
export const PENDING_LIT_FROM = "litigation l LEFT JOIN rera_registrations r ON r.rera_id = l.rera_id LEFT JOIN developers d ON d.id = l.developer_id";

export function pendingLitigationWhere(f: PendingLitigationFilter = {}): Where {
  const w = new Where("l.review_status = 'pending'");
  w.addIf(f.method, "l.match_method = ?", f.method);
  w.addIf(f.forum, "l.forum = ?", f.forum);
  w.search(["l.case_no", "l.parties", "l.rera_id", "r.registered_name", "d.legal_name"], f.q ?? "");
  w.range("l.match_confidence", f.minConf ?? null, f.maxConf ?? null);
  w.dateRange("l.created_at", f.from ?? null, f.to ?? null);
  return w;
}

export async function listPendingLitigation(page = 1, perPage = 50, f: PendingLitigationFilter = {}): Promise<{ rows: PendingLitigation[]; total: number }> {
  const w = pendingLitigationWhere(f);
  const [[{ n }], rows] = await Promise.all([
    query<{ n: number }>(`SELECT COUNT(*) n FROM ${PENDING_LIT_FROM} WHERE ${w.sql}`, w.params),
    query<RowDataPacket>(
      `SELECT l.id, l.forum, l.case_no, DATE_FORMAT(l.filing_date,'%Y-%m-%d') filing_date, l.parties, l.status, DATE_FORMAT(l.next_date,'%Y-%m-%d') next_date,
              l.source_url, l.match_method, l.match_confidence, l.rera_id, r.registered_name, l.developer_id, d.legal_name, l.created_at
         FROM ${PENDING_LIT_FROM}
        WHERE ${w.sql} ORDER BY l.match_confidence DESC, l.id LIMIT ? OFFSET ?`,
      [...w.params, perPage, (page - 1) * perPage],
    ),
  ]);
  return {
    total: Number(n),
    rows: rows.map((r) => ({
      id: Number(r.id), forum: r.forum, caseNo: r.case_no, filingDate: r.filing_date, parties: r.parties, status: r.status, nextDate: r.next_date,
      sourceUrl: r.source_url, matchMethod: r.match_method, matchConfidence: Number(r.match_confidence), reraId: r.rera_id, projectName: r.registered_name,
      developerId: r.developer_id == null ? null : Number(r.developer_id), developerName: r.legal_name, createdAt: String(r.created_at),
    })),
  };
}

export async function reviewLitigation(id: number, decision: "accepted" | "rejected", note: string, actorId: number): Promise<void> {
  const n = cleanText(note, 1000);
  if (decision === "rejected" && !n) throw new Error("Say why the match is rejected (saved with the decision).");
  await inTransaction(async (conn) => {
    const [r] = await conn.query<RowDataPacket[]>("SELECT review_status, match_confidence FROM litigation WHERE id = ? FOR UPDATE", [id]);
    if (!r.length) throw new Error("Case not found.");
    if (r[0].review_status !== "pending") throw new Error("This case was already reviewed.");
    await conn.query("UPDATE litigation SET review_status = ?, reviewed_by = ?, reviewed_at = UTC_TIMESTAMP(), review_note = ? WHERE id = ?", [decision, actorId, n, id]);
    await audit(conn, actorId, `sources.litigation_${decision === "accepted" ? "accept" : "reject"}`, "litigation", id, {
      from: "pending", to: decision, confidence: Number(r[0].match_confidence), note: n,
    });
  });
}

export async function litigationCounts(): Promise<Record<string, number>> {
  const rows = await query<{ review_status: string; n: number }>("SELECT review_status, COUNT(*) n FROM litigation GROUP BY review_status");
  return Object.fromEntries(rows.map((r) => [r.review_status, Number(r.n)]));
}

export { REVIEW_THRESHOLD };
