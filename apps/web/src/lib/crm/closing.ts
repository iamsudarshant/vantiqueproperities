import "server-only";
import type { PoolConnection, RowDataPacket } from "@/lib/pg-compat";
import { writeAudit } from "../audit";
import { query } from "../db";
import { CLOSING_DOCUMENTS, DOC_STATUSES, looksLikeIdNumber, STEP_STATUSES, VERIFICATION_STATUSES } from "./options";
import { addLeadEvent, CrmError, leadScope, lockLead, withTx, type CrmActor } from "./scope";

/**
 * Documentation & closing (spec §6.1 column 6): required documents with their status, verification, booking,
 * agreement and payment status, expected and actual closing dates. Status only: no files and no ID numbers are
 * stored (notes that look like a PAN or Aadhaar number are refused).
 */

export type ClosingInput = {
  verificationStatus: string; bookingStatus: string; agreementStatus: string; paymentStatus: string;
  expectedClosingDate: string | null; actualClosingDate: string | null; notes: string | null;
};

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

async function ensureClosing(conn: PoolConnection, leadId: number, actorId: number): Promise<number> {
  await conn.query("INSERT IGNORE INTO lead_closings (enquiry_id, updated_by) VALUES (?, ?)", [leadId, actorId]);
  const [[c]] = await conn.query<RowDataPacket[]>("SELECT id FROM lead_closings WHERE enquiry_id = ? FOR UPDATE", [leadId]);
  const id = Number(c.id);
  // Seed the standard checklist once (existing rows are left alone).
  for (const doc of CLOSING_DOCUMENTS) {
    await conn.query("INSERT IGNORE INTO lead_closing_documents (closing_id, doc_type, updated_by) VALUES (?, ?, ?)", [id, doc, actorId]);
  }
  return id;
}

export async function saveClosing(actor: CrmActor, leadId: number, c: ClosingInput): Promise<void> {
  if (!(VERIFICATION_STATUSES as readonly string[]).includes(c.verificationStatus)) throw new CrmError("invalid", "Invalid verification status.");
  for (const v of [c.bookingStatus, c.agreementStatus, c.paymentStatus]) {
    if (!(STEP_STATUSES as readonly string[]).includes(v)) throw new CrmError("invalid", "Invalid status.");
  }
  for (const d of [c.expectedClosingDate, c.actualClosingDate]) if (d && !DATE_RE.test(d)) throw new CrmError("invalid", "Dates must be YYYY-MM-DD.");
  if (looksLikeIdNumber(c.notes)) throw new CrmError("invalid", "Notes must not contain PAN, Aadhaar or other ID numbers.");
  await withTx(async (conn) => {
    await lockLead(conn, actor, leadId);
    const id = await ensureClosing(conn, leadId, actor.id);
    const [[before]] = await conn.query<RowDataPacket[]>(
      "SELECT verification_status, booking_status, agreement_status, payment_status, expected_closing_date, actual_closing_date FROM lead_closings WHERE id = ?",
      [id],
    );
    await conn.query(
      `UPDATE lead_closings SET verification_status = ?, booking_status = ?, agreement_status = ?, payment_status = ?,
              expected_closing_date = ?, actual_closing_date = ?, notes = ?, updated_by = ? WHERE id = ?`,
      [c.verificationStatus, c.bookingStatus, c.agreementStatus, c.paymentStatus, c.expectedClosingDate, c.actualClosingDate, c.notes, actor.id, id],
    );
    const after = {
      verification_status: c.verificationStatus, booking_status: c.bookingStatus, agreement_status: c.agreementStatus, payment_status: c.paymentStatus,
      expected_closing_date: c.expectedClosingDate, actual_closing_date: c.actualClosingDate,
    };
    await addLeadEvent(conn, leadId, actor.id, "closing", after);
    await writeAudit(conn, actor.id, "crm.closing.update", "enquiry", leadId, { before, after });
  });
}

export async function setDocumentStatus(actor: CrmActor, leadId: number, docType: string, status: string, notes: string | null): Promise<void> {
  const type = docType.trim().slice(0, 60);
  if (!type) throw new CrmError("invalid", "Choose a document.");
  if (!(DOC_STATUSES as readonly string[]).includes(status)) throw new CrmError("invalid", "Invalid document status.");
  if (looksLikeIdNumber(notes) || looksLikeIdNumber(type)) throw new CrmError("invalid", "Do not enter PAN, Aadhaar or other ID numbers.");
  await withTx(async (conn) => {
    await lockLead(conn, actor, leadId);
    const closingId = await ensureClosing(conn, leadId, actor.id);
    const [[before]] = await conn.query<RowDataPacket[]>("SELECT status FROM lead_closing_documents WHERE closing_id = ? AND doc_type = ?", [closingId, type]);
    await conn.query(
      `INSERT INTO lead_closing_documents (closing_id, doc_type, status, notes, updated_by) VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE status = VALUES(status), notes = COALESCE(VALUES(notes), notes), updated_by = VALUES(updated_by)`,
      [closingId, type, status, notes?.slice(0, 500) ?? null, actor.id],
    );
    await addLeadEvent(conn, leadId, actor.id, "document", { doc: type, status });
    await writeAudit(conn, actor.id, "crm.document.update", "enquiry", leadId, { before: { doc: type, status: before?.status ?? null }, after: { doc: type, status } });
  });
}

export type ClosingRecord = {
  id: number; verification_status: string; booking_status: string; agreement_status: string; payment_status: string;
  expected_closing_date: string | null; actual_closing_date: string | null; notes: string | null; updated_at: string;
  documents: { doc_type: string; status: string; notes: string | null; updated_at: string }[];
};

export async function leadClosing(leadId: number): Promise<ClosingRecord | null> {
  const [c] = await query<Omit<ClosingRecord, "documents">>(
    `SELECT id, verification_status, booking_status, agreement_status, payment_status, expected_closing_date, actual_closing_date, notes, updated_at
       FROM lead_closings WHERE enquiry_id = ?`,
    [leadId],
  );
  if (!c) return null;
  const documents = await query<ClosingRecord["documents"][number]>(
    "SELECT doc_type, status, notes, updated_at FROM lead_closing_documents WHERE closing_id = ? ORDER BY id",
    [c.id],
  );
  return { ...c, id: Number(c.id), documents };
}

export type ClosingRow = {
  id: number; name: string; stage: string; assignee: string | null; project_name: string | null; verification_status: string | null;
  booking_status: string | null; agreement_status: string | null; payment_status: string | null; expected_closing_date: string | null;
  actual_closing_date: string | null; docs_total: number; docs_done: number;
};

/** Leads in Documentation & closing (and won leads with an open closing record) in scope. */
export async function listClosings(actor: CrmActor, view: "open" | "won", opts: { limit: number; offset: number }) {
  const s = leadScope(actor);
  const where = `${s.sql} AND ${view === "open" ? "e.stage = 'closing'" : "e.stage = 'won'"}`;
  const [{ n }] = await query<{ n: number }>(`SELECT COUNT(*) n FROM enquiries e WHERE ${where}`, s.params);
  const rows = await query<ClosingRow>(
    `SELECT e.id, e.name, e.stage, COALESCE(u.full_name, u.email, u.phone) assignee, p.name project_name,
            c.verification_status, c.booking_status, c.agreement_status, c.payment_status, c.expected_closing_date, c.actual_closing_date,
            (SELECT COUNT(*) FROM lead_closing_documents d WHERE d.closing_id = c.id AND d.status <> 'waived') docs_total,
            (SELECT COUNT(*) FROM lead_closing_documents d WHERE d.closing_id = c.id AND d.status = 'verified') docs_done
       FROM enquiries e LEFT JOIN lead_closings c ON c.enquiry_id = e.id
       LEFT JOIN users u ON u.id = e.assigned_to LEFT JOIN projects p ON p.id = e.project_id
      WHERE ${where}
      ORDER BY c.expected_closing_date IS NULL, c.expected_closing_date ASC, e.stage_changed_at DESC LIMIT ? OFFSET ?`,
    [...s.params, opts.limit, opts.offset],
  );
  return { rows: rows.map((r) => ({ ...r, id: Number(r.id), docs_total: Number(r.docs_total), docs_done: Number(r.docs_done) })), total: Number(n) };
}
