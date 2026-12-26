import "server-only";
import type { PoolConnection, RowDataPacket } from "@/lib/pg-compat";
import { pool, query } from "../db";
import { reviewLegal } from "../legal/store";
import { audit } from "../sources/store";
import { computeAndStoreRisk, latestRisk } from "./risk-store";

/**
 * Manual due-diligence checks recorded by the team (Admin → RERA → Manual checks). These are the inputs the risk
 * engine cannot collect itself:
 *  - a court-record search (eCourts / Bombay HC / NCLT / consumer forums) → research_findings, finding_type 'court_search',
 *    review_status 'accepted' (the BUY gate in risk.ts needs one);
 *  - MCA open charges on the promoter → promoter_charges (a manual snapshot replaces the previous manual snapshot);
 *  - other research findings (pending until reviewed) and the review of pending findings / complaints / court cases.
 * Every write is audited; afterwards the registration's risk is recomputed (a new version only when inputs changed).
 */

export const COURT_SOURCES = ["eCourts", "Bombay High Court", "NCLT", "Consumer forums"] as const;
export const MANUAL_CHARGE_PREFIX = "manual:";

type Reg = { reraId: string; developerId: number | null; developerName: string | null; cin: string | null; projectSlug: string | null; name: string };

export async function loadReg(reraId: string): Promise<Reg> {
  const [r] = await query<RowDataPacket>(
    `SELECT r.rera_id, r.developer_id, r.registered_name, d.legal_name, d.cin_or_llpin, p.slug, p.name
       FROM rera_registrations r LEFT JOIN developers d ON d.id = r.developer_id LEFT JOIN projects p ON p.id = r.project_id WHERE r.rera_id = ?`, [reraId],
  );
  if (!r) throw new Error(`Unknown registration ${reraId}.`);
  return { reraId: r.rera_id, developerId: r.developer_id == null ? null : Number(r.developer_id), developerName: r.legal_name ?? null, cin: r.cin_or_llpin ?? null, projectSlug: r.slug ?? null, name: r.name ?? r.registered_name };
}

async function tx<T>(fn: (c: PoolConnection) => Promise<T>): Promise<T> {
  const c = await pool().getConnection();
  try {
    await c.beginTransaction();
    const out = await fn(c);
    await c.commit();
    return out;
  } catch (e) {
    await c.rollback();
    throw e;
  } finally {
    c.release();
  }
}

export type CourtSearchInput = { sources: string[]; searchedOn: string; result: "none" | "found"; cases: string; sourceUrl: string | null; sourceName: string; note: string | null };

export async function recordCourtSearch(reraId: string, i: CourtSearchInput, userId: number): Promise<number> {
  await loadReg(reraId);
  const caseLines = i.cases.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  if (i.result === "found" && !caseLines.length) throw new Error("List the cases found (one per line).");
  const title = i.result === "none"
    ? `Court-record search: no cases found (${i.sources.join(", ")})`
    : `Court-record search: ${caseLines.length} case(s) found (${i.sources.join(", ")})`;
  const detail = [i.result === "found" ? caseLines.join("\n") : null, i.note].filter(Boolean).join("\n\n") || null;
  return tx(async (c) => {
    const [res] = await c.query(
      `INSERT INTO research_findings (rera_id, developer_id, finding_type, nature, severity, adverse, title, detail, source_url, source_name, fetched_at, review_status, reviewed_by, reviewed_at)
       VALUES (?, NULL, 'court_search', ?, ?, 0, ?, ?, ?, ?, ?, 'accepted', ?, UTC_TIMESTAMP())`,
      [reraId, i.result === "none" ? "informational" : "pending", i.result === "none" ? "info" : "medium", title.slice(0, 400), detail, i.sourceUrl, i.sourceName.slice(0, 200), `${i.searchedOn} 00:00:00`, userId],
    );
    const id = Number((res as { insertId: number }).insertId);
    await audit(c, userId, "dd.court_search", "research_finding", id, { reraId, ...i, cases: caseLines });
    return id;
  });
}

export type ChargesInput = { openCount: number; cin: string; checkedOn: string; sourceName: string; sourceUrl: string | null };

/**
 * MCA open charges for the promoter company. promoter_charges has no source column, so each manual snapshot is
 * written as rows whose charge_id is "manual:<CIN>:<date>:<n>" and whose lender column carries the citation. With no
 * open charge, one ":nil" row (status 'unknown') records that the check was done. The previous manual snapshot for the
 * promoter is replaced (it is kept in the audit entry); rows from other sources are never touched.
 */
export async function recordCharges(reraId: string, i: ChargesInput, userId: number): Promise<void> {
  const reg = await loadReg(reraId);
  if (!reg.developerId) throw new Error("This registration has no linked promoter, so MCA charges cannot be recorded against it.");
  const cite = `${i.sourceName}${i.sourceUrl ? ` (${i.sourceUrl})` : ""}, checked ${i.checkedOn}`.slice(0, 300);
  const cin = i.cin.toUpperCase();
  await tx(async (c) => {
    const [before] = await c.query<RowDataPacket[]>("SELECT charge_id, lender, amount, created_on, status FROM promoter_charges WHERE developer_id = ? AND charge_id LIKE ?", [reg.developerId, `${MANUAL_CHARGE_PREFIX}%`]);
    await c.query("DELETE FROM promoter_charges WHERE developer_id = ? AND charge_id LIKE ?", [reg.developerId, `${MANUAL_CHARGE_PREFIX}%`]);
    if (i.openCount === 0) {
      await c.query("INSERT INTO promoter_charges (developer_id, charge_id, lender, amount, created_on, status) VALUES (?, ?, ?, NULL, ?, 'unknown')",
        [reg.developerId, `${MANUAL_CHARGE_PREFIX}${cin}:${i.checkedOn}:nil`.slice(0, 60), `No open charges: ${cite}`.slice(0, 300), i.checkedOn]);
    } else {
      for (let n = 1; n <= i.openCount; n++) {
        await c.query("INSERT INTO promoter_charges (developer_id, charge_id, lender, amount, created_on, status) VALUES (?, ?, ?, NULL, ?, 'open')",
          [reg.developerId, `${MANUAL_CHARGE_PREFIX}${cin}:${i.checkedOn}:${n}`.slice(0, 60), `Open charge ${n} of ${i.openCount}: ${cite}`.slice(0, 300), i.checkedOn]);
      }
    }
    await audit(c, userId, "dd.mca_charges", "developer", reg.developerId, { reraId, cin, openCount: i.openCount, checkedOn: i.checkedOn, source: i.sourceName, sourceUrl: i.sourceUrl, replaced: before });
  });
}

export type FindingInput = {
  findingType: string; nature: "allegation" | "pending" | "established" | "informational"; severity: "info" | "low" | "medium" | "high" | "critical";
  adverse: boolean; title: string; detail: string | null; sourceUrl: string; sourceName: string; foundOn: string;
};

/** A new research finding starts as 'pending' (critical findings always need a review before they count as accepted). */
export async function addFinding(reraId: string, i: FindingInput, userId: number): Promise<number> {
  await loadReg(reraId);
  return tx(async (c) => {
    const [res] = await c.query(
      `INSERT INTO research_findings (rera_id, developer_id, finding_type, nature, severity, adverse, title, detail, source_url, source_name, fetched_at, review_status)
       VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')`,
      [reraId, i.findingType, i.nature, i.severity, i.adverse ? 1 : 0, i.title.slice(0, 400), i.detail, i.sourceUrl, i.sourceName.slice(0, 200), `${i.foundOn} 00:00:00`],
    );
    const id = Number((res as { insertId: number }).insertId);
    await audit(c, userId, "dd.finding_add", "research_finding", id, { reraId, ...i });
    return id;
  });
}

/** Accept / reject a pending research finding that belongs to this registration (or its promoter). */
export async function reviewFinding(reraId: string, id: number, decision: "accepted" | "rejected", note: string, userId: number): Promise<void> {
  const reg = await loadReg(reraId);
  if (decision === "rejected" && !note.trim()) throw new Error("Say why the finding is rejected.");
  await tx(async (c) => {
    const [[f]] = await c.query<RowDataPacket[]>("SELECT id, rera_id, developer_id, review_status, title FROM research_findings WHERE id = ? FOR UPDATE", [id]);
    if (!f) throw new Error("Finding not found.");
    if (f.rera_id !== reg.reraId && (reg.developerId == null || Number(f.developer_id) !== reg.developerId)) throw new Error("This finding belongs to another registration.");
    if (f.review_status !== "pending") throw new Error("This finding was already reviewed.");
    await c.query("UPDATE research_findings SET review_status = ?, reviewed_by = ?, reviewed_at = UTC_TIMESTAMP() WHERE id = ?", [decision, userId, id]);
    await audit(c, userId, decision === "accepted" ? "dd.finding_accept" : "dd.finding_reject", "research_finding", id, { reraId, from: "pending", to: decision, title: f.title, note: note.trim().slice(0, 500) || null });
  });
}

/** Accept / reject a pending complaint, appeal or court case on this registration (or its promoter). Uses the legal review path. */
export async function reviewCase(reraId: string, id: number, decision: "accepted" | "rejected", note: string, userId: number): Promise<void> {
  const reg = await loadReg(reraId);
  const [l] = await query<RowDataPacket>("SELECT rera_id, developer_id FROM litigation WHERE id = ?", [id]);
  if (!l) throw new Error("Record not found.");
  if (l.rera_id !== reg.reraId && (l.rera_id != null || reg.developerId == null || Number(l.developer_id) !== reg.developerId)) throw new Error("This record belongs to another registration.");
  await reviewLegal(id, decision, note, userId);
}

export async function recomputeRisk(reraId: string) {
  const r = await computeAndStoreRisk(reraId);
  return { version: r.version, stored: r.stored, verdict: r.report.verdict, reasons: r.report.verdictReasons, score: r.report.totalScore, band: r.report.band, coverage: r.report.coverage };
}

/** Everything the Manual checks panel shows. */
export async function getManualChecks(reraId: string) {
  const reg = await loadReg(reraId);
  const dev = reg.developerId;
  const [findings, charges, cases, risk] = await Promise.all([
    query<RowDataPacket>(
      `SELECT id, finding_type, nature, severity, adverse, title, detail, source_url, source_name, fetched_at, review_status, reviewed_at
         FROM research_findings WHERE (rera_id = ? ${dev ? "OR developer_id = ?" : ""}) AND finding_type <> 'location_check' ORDER BY review_status = 'pending' DESC, id DESC LIMIT 200`,
      dev ? [reraId, dev] : [reraId],
    ),
    dev ? query<RowDataPacket>("SELECT charge_id, lender, amount, created_on, status FROM promoter_charges WHERE developer_id = ? ORDER BY id", [dev]) : Promise.resolve([] as RowDataPacket[]),
    query<RowDataPacket>(
      `SELECT id, forum, case_no, case_type, filing_date, parties, status, summary, source_url, source_file_id, review_status, entry_kind
         FROM litigation WHERE review_status = 'pending' AND (rera_id = ? ${dev ? "OR (rera_id IS NULL AND developer_id = ?)" : ""}) ORDER BY forum, filing_date DESC, id DESC LIMIT 300`,
      dev ? [reraId, dev] : [reraId],
    ),
    latestRisk(reraId),
  ]);
  const map = (f: RowDataPacket) => ({
    id: Number(f.id), type: String(f.finding_type), nature: String(f.nature), severity: String(f.severity), adverse: !!Number(f.adverse), title: String(f.title), detail: f.detail as string | null,
    sourceUrl: f.source_url as string | null, sourceName: String(f.source_name), fetchedAt: f.fetched_at as string, reviewStatus: String(f.review_status),
  });
  return {
    reg,
    courtSearches: findings.filter((f) => f.finding_type === "court_search").map(map),
    findings: findings.filter((f) => f.finding_type !== "court_search").map(map),
    charges: charges.map((c) => ({ chargeId: c.charge_id as string | null, lender: c.lender as string | null, createdOn: c.created_on as string | null, status: String(c.status) })),
    pendingCases: cases.map((l) => ({
      id: Number(l.id), forum: String(l.forum), caseNo: String(l.case_no), caseType: l.case_type as string | null, date: l.filing_date as string | null, parties: l.parties as string | null,
      status: l.status as string | null, summary: l.summary as string | null, sourceUrl: l.source_url as string | null, sourceFileId: l.source_file_id == null ? null : Number(l.source_file_id),
    })),
    risk: risk ? {
      version: risk.version, computedAt: risk.computedAt, verdict: risk.report.verdict, reasons: risk.report.verdictReasons, score: risk.report.totalScore, band: risk.report.band,
      coverage: risk.report.coverage,
      chargesKnown: risk.report.categories.some((c) => c.signals.some((s) => s.id === "charges" && s.known)),
    } : null,
  };
}
export type ManualChecks = Awaited<ReturnType<typeof getManualChecks>>;
