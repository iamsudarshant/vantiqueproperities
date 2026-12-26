import "server-only";
import type { ResultSetHeader, RowDataPacket } from "@/lib/pg-compat";
import { pool } from "../db";
import { consolidate } from "./consolidate";
import { mergeProject, type MergeReport } from "./merge";
import { computeAndStoreRisk } from "./risk-store";
import { normalizeRegistrationNo } from "./normalize";

/**
 * Admin review of L1 fields and "apply to project". Only the review columns of extracted_fields change; the verbatim
 * original is never edited. Every action writes audit_log.
 */

export async function setFieldStatus(fieldId: number, status: "verified" | "rejected" | "manual_review", userId: number, note?: string | null): Promise<void> {
  if (!Number.isInteger(fieldId) || fieldId <= 0) throw new Error("Invalid field.");
  const [[f]] = await pool().query<RowDataPacket[]>("SELECT id, file_id, field_path, verification_status, is_sensitive FROM extracted_fields WHERE id = ?", [fieldId]);
  if (!f) throw new Error("Field not found.");
  const cleanNote = note?.trim().slice(0, 500) || null;
  const [res] = await pool().query<ResultSetHeader>(
    `UPDATE extracted_fields SET verification_status = ?, verified_by = ?, verified_at = UTC_TIMESTAMP(),
            note = IF(? IS NULL, note, CONCAT_WS('; ', note, CAST(? AS text))) WHERE id = ?`,
    [status, userId, cleanNote, cleanNote ? `${status} by reviewer: ${cleanNote}` : null, fieldId],
  );
  if (!res.affectedRows) throw new Error("Field not found.");
  await pool().query("INSERT INTO audit_log (actor_id, action, entity_type, entity_id, diff_json) VALUES (?, ?, 'extracted_field', ?, ?)", [
    userId, `dd.field_${status}`, String(fieldId), JSON.stringify({ fileId: Number(f.file_id), fieldPath: f.field_path, before: f.verification_status, after: status, note: cleanNote }),
  ]);
}

/** Merge (dry-run or apply) one registration, then refresh its risk assessment when applied. */
export async function applyToProject(reraIdRaw: string, userId: number, opts: { dryRun: boolean }): Promise<{ report: MergeReport; riskVersion: number | null }> {
  const reraId = normalizeRegistrationNo(reraIdRaw);
  if (!reraId) throw new Error("Not a MahaRERA registration number.");
  const { projects } = await consolidate({ reraId });
  const cons = projects.find((p) => p.registrationNo === reraId);
  if (!cons) throw new Error(`No source-file captures for ${reraId}.`);
  const report = await mergeProject(cons, { dryRun: opts.dryRun, userId });
  let riskVersion: number | null = null;
  if (!opts.dryRun && !report.newProjectCandidate) riskVersion = (await computeAndStoreRisk(reraId, { consolidated: cons })).version;
  await pool().query("INSERT INTO audit_log (actor_id, action, entity_type, entity_id, diff_json) VALUES (?, ?, 'rera_registration', ?, ?)", [
    userId, opts.dryRun ? "dd.apply_preview" : "dd.apply", reraId, JSON.stringify({ changes: report.changes.length, conflicts: report.conflicts.length, skipped: report.skipped.length, location: report.location }),
  ]);
  return { report, riskVersion };
}
