import "server-only";
import type { RowDataPacket } from "@/lib/pg-compat";
import { pool } from "../db";
import { applyOverlay, type Payload } from "./extract";
import { overlayChecks } from "./import";
import { MAHARERA_ASSESSMENT_SHORT } from "./source-label";
import { consolidateAll, type CaptureInput, type Consolidated } from "./consolidate-core";

export * from "./consolidate-core";

/**
 * Stages 4–5 against the DB: load the best extraction per file (claude-session > claude-vision > tesseract, latest
 * first) with the verifier overlay applied, consolidate by registration number, and (with write) record discrepancies:
 *  - field conflicts between captures → conflict_log (entity 'dd_capture', both values, resolution NULL) and the
 *    involved extracted_fields rows → 'conflict' (verified rows are left as they are);
 *  - capture-level data-quality flags → conflict_log (entity 'dd_quality', resolution NULL);
 *  - coordinates shared by several registrations → conflict_log (entity 'dd_quality', field 'shared_coordinates').
 * Nothing is ever resolved here.
 */

const ENGINE_RANK = "FIELD(e.engine, 'claude-session', 'claude-vision', 'tesseract', 'pdf-text', 'docx', 'xlsx')";

export async function loadCaptures(opts: { reraId?: string; fileIds?: number[] } = {}): Promise<CaptureInput[]> {
  const where: string[] = ["f.status <> 'missing'", "e.engine <> 'claude-verifier'", "e.status IN ('ok','partial')", "e.payload IS NOT NULL"];
  const params: unknown[] = [];
  if (opts.reraId) {
    where.push("(e.registration_no = ? OR f.related_rera_id = ?)");
    params.push(opts.reraId, opts.reraId);
  }
  if (opts.fileIds?.length) {
    where.push("f.id IN (?)");
    params.push(opts.fileIds);
  }
  const [rows] = await pool().query<RowDataPacket[]>(
    `SELECT f.id file_id, f.rel_path, f.sha256, e.id extraction_id, e.engine, e.payload
       FROM source_files f JOIN file_extractions e ON e.file_id = f.id
      WHERE ${where.join(" AND ")}
      ORDER BY f.id, ${ENGINE_RANK}, e.id DESC`,
    params,
  );
  const out: CaptureInput[] = [];
  const seen = new Set<number>();
  for (const r of rows) {
    const fileId = Number(r.file_id);
    if (seen.has(fileId)) continue;
    seen.add(fileId);
    const payload = JSON.parse(r.payload) as Payload;
    const checks = await overlayChecks(fileId);
    out.push({ fileId, file: r.rel_path, sha256: r.sha256, extractionId: Number(r.extraction_id), engine: r.engine, payload: checks.length ? applyOverlay(payload, checks) : payload });
  }
  return out;
}

export async function consolidate(opts: { reraId?: string } = {}) {
  return consolidateAll(await loadCaptures(opts));
}

const clip = (s: string | null | undefined, n = 1000) => (s == null ? null : s.slice(0, n));

async function logConflict(entity: string, entityId: string, field: string, a: string | null, sa: string, b: string | null, sb: string): Promise<boolean> {
  const [[dup]] = await pool().query<RowDataPacket[]>(
    "SELECT id FROM conflict_log WHERE entity = ? AND entity_id = ? AND field = ? AND value_a <=> ? AND value_b <=> ? LIMIT 1",
    [entity, entityId, field.slice(0, 64), clip(a), clip(b)],
  );
  if (dup) return false;
  await pool().query("INSERT INTO conflict_log (entity, entity_id, field, value_a, source_a, value_b, source_b) VALUES (?, ?, ?, ?, ?, ?, ?)", [
    entity, entityId, field.slice(0, 64), clip(a), sa.slice(0, 200), clip(b), sb.slice(0, 200),
  ]);
  return true;
}

// User-facing source text: never the evidence file name (owner decision 2026-11-18).
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- signature kept for call sites; args intentionally ignored
const src = (_file: string, _fileId: number, _tile: string | number | null) => MAHARERA_ASSESSMENT_SHORT;

export type DiscrepancySummary = { projects: number; captures: number; multiCapture: number; conflicts: number; flags: number; shared: number; missing: number; written: number };

/** Write discrepancies for every consolidated project (idempotent: identical conflict rows are not duplicated). */
export async function writeDiscrepancies(projects: Consolidated[], shared: Map<string, string[]>, onProject?: (reg: string) => void): Promise<DiscrepancySummary> {
  const sum: DiscrepancySummary = { projects: projects.length, captures: 0, multiCapture: 0, conflicts: 0, flags: 0, shared: shared.size, missing: 0, written: 0 };
  for (const p of projects) {
    sum.captures += p.captures.length;
    if (p.captures.length > 1) sum.multiCapture++;
    sum.missing += p.missing.length;
    for (const c of p.conflicts) {
      sum.conflicts++;
      const [a, ...rest] = c.values;
      for (const b of rest) {
        if (a.normalized.toUpperCase() === b.normalized.toUpperCase()) continue;
        if (await logConflict("dd_capture", p.registrationNo, c.field, a.original, src(a.file, a.fileId, a.tile), b.original, src(b.file, b.fileId, b.tile))) sum.written++;
      }
      for (const v of c.values) {
        await pool().query(
          `UPDATE extracted_fields ef
              SET verification_status = 'conflict', note = CONCAT_WS('; ', ef.note, 'differs between captures of the same registration')
             FROM file_extractions e
            WHERE e.id = ef.extraction_id AND ef.file_id = ? AND ef.field_path = ? AND e.engine <> 'claude-verifier' AND ef.verification_status IN ('unverified','manual_review')`,
          [v.fileId, c.field],
        );
      }
    }
    for (const f of p.flags) {
      if (f.code === "check") continue; // leaf-level checks already sit on extracted_fields as manual_review
      sum.flags++;
      if (await logConflict("dd_quality", p.registrationNo, `${f.code}:${f.field}`, f.message, src(f.file, f.fileId, null), null, "data-quality check")) sum.written++;
    }
    onProject?.(p.registrationNo);
  }
  for (const [key, regs] of shared) {
    for (const reg of regs) {
      if (await logConflict("dd_quality", reg, "shared_coordinates", key, "MahaRERA page coordinates", regs.filter((r) => r !== reg).join(", "), "same coordinates on other registration(s)")) sum.written++;
    }
  }
  await pool().query("INSERT INTO audit_log (actor_id, action, entity_type, entity_id, diff_json) VALUES (NULL, 'dd.discrepancies', 'conflict_log', 'dd', ?)", [JSON.stringify(sum)]);
  return sum;
}
