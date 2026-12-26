import "server-only";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { PoolConnection, ResultSetHeader, RowDataPacket } from "@/lib/pg-compat";
import { pool } from "../db";
import { flattenPayload, getPath, recaptureReason, toCapture, unreadableList, type FieldRow, type OverlayCheck, type Payload } from "./extract";
import { reclassify } from "./inventory";
import { normalizeField, normalizeRegistrationNo } from "./normalize";
import { extractDir } from "./paths";

/**
 * Stage 2 import (L1): transcription JSONs (data/projects-extract/json, engine 'claude-session') and the verifier
 * overlays (data/projects-extract/verification, engine 'claude-verifier') → file_extractions + extracted_fields.
 * Append-only: a payload already stored for (file, engine, engine_version, payload_sha) is skipped.
 */

export const SESSION_ENGINE_VERSION = "claude-session-2026-11-18";
export const VERIFIER_ENGINE_VERSION = "claude-verifier-2026-11-18";

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

export type ImportSummary = { files: number; inserted: number; skipped: number; unmatched: string[]; fields: number; manualReview: number; recapture: number; errors: string[] };

const CHUNK = 400;

/** Batch insert of field rows (large tables: 100+ documents, 50+ unit rows). */
export async function insertFields(conn: PoolConnection, extractionId: number, fileId: number, rows: FieldRow[]): Promise<void> {
  for (let i = 0; i < rows.length; i += CHUNK) {
    const part = rows.slice(i, i + CHUNK);
    await conn.query(
      `INSERT IGNORE INTO extracted_fields (extraction_id, file_id, field_path, section, original_value, normalized_value, unit, tile_or_page, confidence, is_sensitive, verification_status, note)
       VALUES ${part.map(() => "(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").join(", ")}`,
      part.flatMap((r) => [extractionId, fileId, r.fieldPath, r.section, r.original, r.normalized, r.unit, r.tile, r.confidence, r.sensitive ? 1 : 0, r.status, r.note]),
    );
  }
}

/** source_files row for a payload's "file" (exact base name of a scanned file). */
export async function findFileId(fileName: string): Promise<number | null> {
  const base = path.basename(fileName.replace(/\\/g, "/"));
  const [rows] = await pool().query<RowDataPacket[]>(
    "SELECT id FROM source_files WHERE rel_path = ? OR rel_path LIKE ? ORDER BY (rel_path = ?) DESC, id LIMIT 2", [base, `%/${base.replace(/[%_\\]/g, "\\$&")}`, base],
  );
  return rows[0] ? Number(rows[0].id) : null;
}

async function tx<T>(fn: (c: PoolConnection) => Promise<T>): Promise<T> {
  const c = await pool().getConnection();
  try {
    await c.beginTransaction();
    const r = await fn(c);
    await c.commit();
    return r;
  } catch (e) {
    await c.rollback().catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

/** Store one extraction payload (any engine) with its flattened fields. Returns the extraction id, or null if already stored. */
export async function storeExtraction(o: {
  fileId: number; engine: "claude-session" | "tesseract" | "claude-vision" | "pdf-text" | "docx" | "xlsx"; engineVersion: string; payload: Payload | null;
  ocrText?: string | null; sourceName?: string | null; status?: "ok" | "partial" | "failed" | "skipped"; error?: string | null;
}): Promise<{ id: number | null; fields: FieldRow[] }> {
  const text = o.payload ? JSON.stringify(o.payload) : "";
  const payloadSha = sha256(`${text}\n${o.ocrText ?? ""}\n${o.status ?? ""}`);
  const fields = o.payload ? flattenPayload(o.payload, o.engine) : [];
  const unread = o.payload ? unreadableList(o.payload).length : 0;
  const reg = o.payload ? normalizeRegistrationNo(getPath(o.payload, "basic.registrationNumber")) : null;
  const status = o.status ?? (unread ? "partial" : "ok");
  const id = await tx(async (c) => {
    const [res] = await c.query<ResultSetHeader>(
      `INSERT IGNORE INTO file_extractions (file_id, engine, engine_version, status, payload, payload_sha, source_name, ocr_text, unreadable_count, registration_no, error)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [o.fileId, o.engine, o.engineVersion, status, o.payload ? text : null, payloadSha, o.sourceName ?? null, o.ocrText ?? null, unread, reg, o.error ?? null],
    );
    if (!res.affectedRows) return null;
    await insertFields(c, res.insertId, o.fileId, fields);
    return res.insertId;
  });
  return { id, fields };
}

/** File status after a transcription: processed / manual_review / failed, plus "needs recapture" for banner-hidden rows. */
async function updateFileStatus(fileId: number, payload: Payload, fields: FieldRow[]) {
  const cap = toCapture(payload);
  const recap = recaptureReason(cap);
  const review = fields.some((f) => f.status === "manual_review") || cap.flags.length > 0;
  await pool().query(
    `UPDATE source_files SET status = IF(status IN ('duplicate','missing'), status, ?), needs_recapture = ?, recapture_reason = ?,
            related_rera_id = COALESCE(?, related_rera_id), processed_at = UTC_TIMESTAMP(), error = NULL WHERE id = ?`,
    [review ? "manual_review" : "processed", recap ? 1 : 0, recap?.slice(0, 500) ?? null, cap.registrationNo, fileId],
  );
}

/** Import every data/projects-extract/json/*.json as engine 'claude-session'. */
export async function importSessionJsons(opts: { dir?: string; onFile?: (f: string) => void } = {}): Promise<ImportSummary> {
  const dir = opts.dir ?? path.join(extractDir(), "json");
  const names = (await readdir(dir)).filter((f) => f.endsWith(".json")).sort();
  const sum: ImportSummary = { files: names.length, inserted: 0, skipped: 0, unmatched: [], fields: 0, manualReview: 0, recapture: 0, errors: [] };
  for (const name of names) {
    try {
      const payload = JSON.parse(await readFile(path.join(dir, name), "utf8")) as Payload;
      const fileId = typeof payload.file === "string" ? await findFileId(payload.file) : null;
      if (!fileId) {
        sum.unmatched.push(name);
        continue;
      }
      const { id, fields } = await storeExtraction({ fileId, engine: "claude-session", engineVersion: SESSION_ENGINE_VERSION, payload, sourceName: `data/projects-extract/json/${name}` });
      if (id) {
        sum.inserted++;
        sum.fields += fields.length;
        sum.manualReview += fields.filter((f) => f.status === "manual_review").length;
      } else sum.skipped++;
      await updateFileStatus(fileId, payload, fields);
      if (recaptureReason(toCapture(payload))) sum.recapture++;
      await reclassify(fileId);
    } catch (e) {
      sum.errors.push(`${name}: ${e instanceof Error ? e.message : String(e)}`);
    }
    opts.onFile?.(name);
  }
  await pool().query("INSERT INTO audit_log (actor_id, action, entity_type, entity_id, diff_json) VALUES (NULL, 'dd.import', 'file_extractions', 'claude-session', ?)", [
    JSON.stringify({ ...sum, unmatched: sum.unmatched.slice(0, 50), errors: sum.errors.slice(0, 50) }),
  ]);
  return sum;
}

/* ------------------------------------------------------------------ verification overlay */

export type OverlaySummary = { files: number; applied: number; unmatched: string[]; confirmed: number; rejected: number; added: number; unreadable: number; ignored: number };

const pathPrefixLike = (p: string) => `${p.replace(/[%_\\]/g, "\\$&")}%`;

/**
 * Apply data/projects-extract/verification/*.json:
 *  confirmed → verified (sanity-check notes stay as data-quality warnings);
 *  corrected → original 'rejected', verifier value added as a 'claude-verifier' row 'verified';
 *  missing_from_json → verifier value added 'verified' (original null row, if any, stays);
 *  not_present → original 'rejected' (L3 treats the value as null);
 *  unreadable → left as is (manual_review).
 * Row-level paths (units.rows[2]) apply to every leaf under them. ".length" checks are informational.
 */
export async function importVerification(opts: { dir?: string } = {}): Promise<OverlaySummary> {
  const dir = opts.dir ?? path.join(extractDir(), "verification");
  const sum: OverlaySummary = { files: 0, applied: 0, unmatched: [], confirmed: 0, rejected: 0, added: 0, unreadable: 0, ignored: 0 };
  if (!existsSync(dir)) return sum;
  const names = (await readdir(dir)).filter((f) => f.endsWith(".json")).sort();
  sum.files = names.length;
  for (const name of names) {
    const raw = await readFile(path.join(dir, name), "utf8");
    const ov = JSON.parse(raw) as { file?: string; checks?: OverlayCheck[] };
    const fileId = ov.file ? await findFileId(ov.file) : null;
    if (!fileId) {
      sum.unmatched.push(name);
      continue;
    }
    const [[base]] = await pool().query<RowDataPacket[]>(
      "SELECT id FROM file_extractions WHERE file_id = ? AND engine = 'claude-session' ORDER BY id DESC LIMIT 1", [fileId],
    );
    if (!base) {
      sum.unmatched.push(`${name} (no claude-session extraction)`);
      continue;
    }
    const baseId = Number(base.id);
    const checks = (ov.checks ?? []).filter((c) => c && typeof c.field_path === "string");
    await tx(async (c) => {
      // The overlay itself is an L1 extraction (append-only, idempotent by payload hash).
      const [res] = await c.query<ResultSetHeader>(
        `INSERT IGNORE INTO file_extractions (file_id, engine, engine_version, status, payload, payload_sha, source_name, unreadable_count)
         VALUES (?, 'claude-verifier', ?, 'ok', ?, ?, ?, ?)`,
        [fileId, VERIFIER_ENGINE_VERSION, raw.trim() ? JSON.stringify(ov) : null, sha256(raw), `data/projects-extract/verification/${name}`, checks.filter((x) => x.verdict === "unreadable").length],
      );
      const [[vx]] = await c.query<RowDataPacket[]>(
        "SELECT id FROM file_extractions WHERE file_id = ? AND engine = 'claude-verifier' AND engine_version = ? AND payload_sha = ?", [fileId, VERIFIER_ENGINE_VERSION, sha256(raw)],
      );
      const verifierId = Number(vx.id);
      if (!res.affectedRows) return; // same overlay already applied
      sum.applied++;
      const added: FieldRow[] = [];
      for (const ck of checks) {
        const fp = ck.field_path;
        if (/\.length$/.test(fp)) {
          sum.ignored++;
          continue;
        }
        const note = `verifier: ${ck.verdict}${ck.note ? ` — ${ck.note}` : ""}`.slice(0, 1000);
        const exact = "(field_path = ? OR field_path LIKE ? OR field_path LIKE ?)";
        const ps = [fp, pathPrefixLike(`${fp}.`), pathPrefixLike(`${fp}[`)];
        if (ck.verdict === "confirmed") {
          await c.query(
            `UPDATE extracted_fields SET verification_status = 'verified', verified_at = UTC_TIMESTAMP(), note = CONCAT_WS('; ', note, CAST(? AS text))
              WHERE extraction_id = ? AND ${exact} AND verification_status IN ('unverified','manual_review')`,
            [note, baseId, ...ps],
          );
          sum.confirmed++;
        } else if (ck.verdict === "not_present" || ck.verdict === "corrected") {
          await c.query(
            `UPDATE extracted_fields SET verification_status = 'rejected', verified_at = UTC_TIMESTAMP(), note = CONCAT_WS('; ', note, CAST(? AS text))
              WHERE extraction_id = ? AND ${exact}`, [note, baseId, ...ps],
          );
          sum.rejected++;
          if (ck.verdict === "corrected" && ck.observed != null) added.push(verifierRow(fp, ck, note));
        } else if (ck.verdict === "missing_from_json") {
          if (ck.observed != null) added.push(verifierRow(fp, ck, note));
        } else if (ck.verdict === "unreadable") {
          await c.query(
            `UPDATE extracted_fields SET verification_status = 'manual_review', note = CONCAT_WS('; ', note, CAST(? AS text))
              WHERE extraction_id = ? AND ${exact} AND verification_status = 'unverified'`, [note, baseId, ...ps],
          );
          sum.unreadable++;
        } else sum.ignored++;
      }
      if (added.length) {
        await insertFields(c, verifierId, fileId, added);
        sum.added += added.length;
      }
    });
  }
  await pool().query("INSERT INTO audit_log (actor_id, action, entity_type, entity_id, diff_json) VALUES (NULL, 'dd.import_verification', 'file_extractions', 'claude-verifier', ?)", [
    JSON.stringify(sum),
  ]);
  return sum;
}

function verifierRow(fp: string, ck: OverlayCheck, note: string): FieldRow {
  const n = normalizeField(fp, ck.observed);
  return {
    fieldPath: fp.slice(0, 255), section: fp.split(/[.[]/)[0].slice(0, 60), original: String(ck.observed), normalized: n.sensitive ? null : n.value, unit: n.unit,
    tile: ck.tile == null ? null : String(ck.tile), confidence: 0.95, sensitive: n.sensitive, status: "verified", note,
  };
}

/** Overlay checks stored for a file (latest verifier extraction), for building the effective payload. */
export async function overlayChecks(fileId: number): Promise<OverlayCheck[]> {
  const [[r]] = await pool().query<RowDataPacket[]>(
    "SELECT payload FROM file_extractions WHERE file_id = ? AND engine = 'claude-verifier' ORDER BY id DESC LIMIT 1", [fileId],
  );
  if (!r?.payload) return [];
  const ov = JSON.parse(r.payload) as { checks?: OverlayCheck[] };
  return ov.checks ?? [];
}
