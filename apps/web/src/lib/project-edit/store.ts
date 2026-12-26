import "server-only";
import type { PoolConnection, ResultSetHeader, RowDataPacket } from "@/lib/pg-compat";
import { pool, query } from "../db";
import { ADMIN_EDIT_SOURCE_TYPE, ROW_FIELD, SECTION_LOCK_FIELD } from "../dd/merge-pure";
import { computeAndStoreRisk, latestRisk } from "../dd/risk-store";
import { ADMIN_EDIT_SOURCE_NAME } from "../dd/source-label";
import { scrub } from "../dd/source-record";
import { recomputeProjects } from "../importer/run";
import { diffValues, GROUPS, ROWS, type Change, type FieldErrors, type GroupKey, type RowKey, type Values } from "./specs";

/**
 * Admin → Projects → [id] record editor (owner request 2026-11-18). Every write, in one transaction:
 *   - checks the registration belongs to the project and the row belongs to the registration,
 *   - writes record_history (old → new per changed column; a removed row keeps its full JSON),
 *   - writes field_provenance with source_type 'admin_edit' (source "Vantique Properties team correction",
 *     extraction_method 'manual', confidence 1.00 verified / 0.80 indicative) - automated merges never overwrite these
 *     (lib/dd/merge-pure adminHolds*); row sections also get a section lock ('_rows') so removed rows are not re-added,
 *   - writes one audit_log row (diff_json: changes or the full removed row, the editor's source note).
 * Layer-1 tables (source_files, file_extractions, extracted_fields) are never touched. Callers recompute risk afterwards.
 */

export class EditError extends Error {
  constructor(message: string, public errors?: FieldErrors) {
    super(message);
    this.name = "EditError";
  }
}

export type Target = { projectId: number; reraId: string };
export type Meta = { sourceNote: string; verified: boolean };
type Reg = { rera_id: string; project_id: number; developer_id: number | null };

async function inTx<T>(fn: (c: PoolConnection) => Promise<T>): Promise<T> {
  const conn = await pool().getConnection();
  try {
    await conn.beginTransaction();
    const r = await fn(conn);
    await conn.commit();
    return r;
  } catch (e) {
    await conn.rollback().catch(() => {});
    throw friendly(e);
  } finally {
    conn.release();
  }
}

/** MariaDB errors → editor-readable messages (never SQL). */
function friendly(e: unknown): unknown {
  const code = (e as { code?: string; errno?: number })?.code;
  const errno = (e as { errno?: number })?.errno;
  if (code === "ER_DUP_ENTRY") return new EditError("Another record already has these values (for example the same name, number or case). Change them and save again.");
  if (code === "ER_CHECK_CONSTRAINT_VIOLATED" || errno === 4025) return new EditError("These values break a data rule (for example dates in the wrong order or coordinates outside Maharashtra).");
  if (code === "ER_DATA_TOO_LONG" || code === "ER_WARN_DATA_OUT_OF_RANGE") return new EditError("A value is too long or out of range.");
  return e;
}

async function loadReg(conn: PoolConnection, t: Target): Promise<Reg> {
  const [[r]] = await conn.query<RowDataPacket[]>(
    "SELECT rera_id, project_id, developer_id FROM rera_registrations WHERE rera_id = ? AND project_id = ? FOR UPDATE", [t.reraId, t.projectId],
  );
  if (!r) throw new EditError("This registration is not part of the project.");
  return { rera_id: r.rera_id, project_id: Number(r.project_id), developer_id: r.developer_id == null ? null : Number(r.developer_id) };
}

async function adminSourceId(conn: PoolConnection): Promise<number> {
  const [[s]] = await conn.query<RowDataPacket[]>("SELECT id FROM sources WHERE code = 'admin_entry'");
  if (!s) throw new Error("Source 'admin_entry' is missing; run the migrations.");
  return Number(s.id);
}

const str = (v: unknown) => (v == null ? null : typeof v === "object" ? JSON.stringify(v) : String(v));
const plain = (r: RowDataPacket | Record<string, unknown>) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, typeof v === "bigint" ? String(v) : v]));

async function history(conn: PoolConnection, entity: string, entityId: string, field: string, oldV: unknown, newV: unknown, userId: number) {
  await conn.query("INSERT INTO record_history (entity, entity_id, field, old_value, new_value, source, changed_by) VALUES (?, ?, ?, ?, ?, ?, ?)", [
    entity, entityId.slice(0, 64), field.slice(0, 64), str(oldV)?.slice(0, 2000) ?? null, str(newV)?.slice(0, 2000) ?? null, ADMIN_EDIT_SOURCE_NAME, userId,
  ]);
}

async function provenance(conn: PoolConnection, srcId: number, entityType: string, entityId: string, field: string, value: unknown, meta: Meta, userId: number) {
  const [res] = await conn.query<ResultSetHeader>(
    `INSERT INTO field_provenance (entity_type, entity_id, field_name, value_json, source_id, source_name, source_type, source_ref, retrieved_at,
                                   verified_at, verified_by, confidence, confidence_score, extraction_method)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(), IF(?, UTC_TIMESTAMP(), NULL), ?, ?, ?, 'manual')`,
    [entityType, entityId.slice(0, 64), field.slice(0, 64), JSON.stringify(value ?? null), srcId, ADMIN_EDIT_SOURCE_NAME, ADMIN_EDIT_SOURCE_TYPE,
      // Never a screenshot file name in user-facing source text.
      (scrub(meta.sourceNote) ?? meta.sourceNote).slice(0, 1000), meta.verified ? 1 : 0, userId, meta.verified ? "verified" : "indicative", meta.verified ? 1 : 0.8],
  );
  await conn.query(
    "UPDATE field_provenance SET is_current = 0, superseded_by = ? WHERE entity_type = ? AND entity_id = ? AND field_name = ? AND is_current = 1 AND id <> ?",
    [res.insertId, entityType, entityId.slice(0, 64), field.slice(0, 64), res.insertId],
  );
}

async function audit(conn: PoolConnection, userId: number, action: string, entityType: string, entityId: string, diff: unknown) {
  await conn.query("INSERT INTO audit_log (actor_id, action, entity_type, entity_id, diff_json) VALUES (?, ?, ?, ?, ?)", [
    userId, action.slice(0, 60), entityType, entityId.slice(0, 64), JSON.stringify(diff),
  ]);
}

const sqlCol = (c: string) => {
  if (!/^[a-z_][a-z0-9_]{0,63}$/.test(c)) throw new Error(`Invalid column ${c}`);
  return `\`${c}\``;
};

/* ------------------------------------------------------------------ scalar groups */

export async function saveGroup(key: GroupKey, t: Target, values: Values, meta: Meta, userId: number): Promise<{ changes: Change[] }> {
  const spec = GROUPS[key];
  return inTx(async (conn) => {
    const reg = await loadReg(conn, t);
    let keyCol = "rera_id", keyVal: string | number = reg.rera_id;
    if (spec.table === "developers") {
      if (!reg.developer_id) throw new EditError("No promoter company is linked to this registration.");
      keyCol = "id";
      keyVal = reg.developer_id;
    }
    const entityId = String(keyVal);
    const cols = spec.fields.map((f) => f.col);
    const [[cur]] = await conn.query<RowDataPacket[]>(`SELECT ${cols.map(sqlCol).join(", ")} FROM ${spec.table} WHERE ${keyCol} = ? FOR UPDATE`, [keyVal]);
    if (!cur && spec.table !== "rera_project_details") throw new EditError("Record not found.");
    const changes = diffValues(spec.fields, cur, values);
    if (!changes.length) return { changes };
    if (!cur) await conn.query("INSERT INTO rera_project_details (rera_id) VALUES (?)", [reg.rera_id]);
    await conn.query(`UPDATE ${spec.table} SET ${changes.map((c) => `${sqlCol(c.col)} = ?`).join(", ")} WHERE ${keyCol} = ?`, [...changes.map((c) => values[c.col]), keyVal]);
    const src = await adminSourceId(conn);
    for (const c of changes) {
      await history(conn, spec.table, entityId, c.col, c.before, c.after, userId);
      await provenance(conn, src, spec.table, entityId, c.col, c.after, meta, userId);
    }
    if (spec.table === "rera_registrations") await recomputeProjects(conn, [t.projectId]);
    await audit(conn, userId, `project_edit.${key}`, spec.table, entityId, { projectId: t.projectId, reraId: reg.rera_id, changes, sourceNote: meta.sourceNote, verified: meta.verified });
    return { changes };
  });
}

/* ------------------------------------------------------------------ row sections */

const rowEntityId = (key: RowKey, reraId: string, id: number) => (key === "litigation" ? String(id) : `${reraId}:${id}`);

async function loadRow(conn: PoolConnection, key: RowKey, reg: Reg, id: number): Promise<Record<string, unknown>> {
  const spec = ROWS[key];
  const [[row]] = key === "litigation"
    ? await conn.query<RowDataPacket[]>("SELECT * FROM litigation WHERE id = ? AND (rera_id = ? OR (rera_id IS NULL AND developer_id <=> ?)) FOR UPDATE", [id, reg.rera_id, reg.developer_id ?? -1])
    : await conn.query<RowDataPacket[]>(`SELECT * FROM ${spec.table} WHERE id = ? AND rera_id = ? FOR UPDATE`, [id, reg.rera_id]);
  if (!row) throw new EditError("This row does not belong to the registration (it may have been removed).");
  return plain(row);
}

async function lockSection(conn: PoolConnection, src: number, key: RowKey, reg: Reg, op: string, id: number, meta: Meta, userId: number) {
  await provenance(conn, src, ROWS[key].table, reg.rera_id, SECTION_LOCK_FIELD, { op, id }, meta, userId);
}

export async function saveRow(key: RowKey, t: Target, rowId: number | null, values: Values, meta: Meta, userId: number): Promise<{ id: number; changes: Change[] }> {
  const spec = ROWS[key];
  return inTx(async (conn) => {
    const reg = await loadReg(conn, t);
    const src = await adminSourceId(conn);
    const cols = spec.fields.map((f) => f.col);
    let id: number, changes: Change[];
    if (rowId) {
      const row = await loadRow(conn, key, reg, rowId);
      changes = diffValues(spec.fields, row, values);
      if (!changes.length) return { id: rowId, changes };
      const extra = key === "litigation" ? ", reviewed_by = ?, reviewed_at = UTC_TIMESTAMP(), match_method = 'manual'" : "";
      await conn.query(
        `UPDATE ${spec.table} SET ${changes.map((c) => `${sqlCol(c.col)} = ?`).join(", ")}${extra} WHERE id = ?`,
        [...changes.map((c) => values[c.col]), ...(key === "litigation" ? [userId] : []), rowId],
      );
      id = rowId;
      for (const c of changes) await history(conn, spec.table, rowEntityId(key, reg.rera_id, id), c.col, c.before, c.after, userId);
    } else {
      const base: Record<string, unknown> = { rera_id: reg.rera_id };
      if (key === "persons") base.developer_id = reg.developer_id;
      if (key === "litigation") {
        Object.assign(base, { developer_id: reg.developer_id, match_method: "manual", match_confidence: 1, entry_kind: "manual", extraction_method: "manual", reviewed_by: userId });
      }
      const all = { ...base, ...Object.fromEntries(cols.map((c) => [c, values[c] ?? null])) };
      const keys = Object.keys(all);
      const [ins] = await conn.query<ResultSetHeader>(
        `INSERT INTO ${spec.table} (${keys.map(sqlCol).join(", ")}${key === "litigation" ? ", fetched_at, reviewed_at" : ""})
         VALUES (${keys.map(() => "?").join(", ")}${key === "litigation" ? ", UTC_TIMESTAMP(), UTC_TIMESTAMP()" : ""})`,
        keys.map((k) => all[k]),
      );
      id = ins.insertId;
      changes = cols.filter((c) => values[c] != null).map((c) => ({ col: c, before: null, after: values[c] }));
      await history(conn, spec.table, rowEntityId(key, reg.rera_id, id), ROW_FIELD, null, Object.fromEntries(cols.map((c) => [c, values[c] ?? null])), userId);
    }
    const [[now]] = await conn.query<RowDataPacket[]>(`SELECT ${cols.map(sqlCol).join(", ")} FROM ${spec.table} WHERE id = ?`, [id]);
    await provenance(conn, src, spec.table, rowEntityId(key, reg.rera_id, id), ROW_FIELD, plain(now), meta, userId);
    await lockSection(conn, src, key, reg, rowId ? "update" : "insert", id, meta, userId);
    await audit(conn, userId, `project_edit.${rowId ? "update" : "add"}_${key}`, spec.table, rowEntityId(key, reg.rera_id, id), {
      projectId: t.projectId, reraId: reg.rera_id, id, changes, sourceNote: meta.sourceNote, verified: meta.verified,
    });
    return { id, changes };
  });
}

/** Removes a row (litigation: soft delete → review_status 'rejected'). The full row is kept in audit_log / record_history. */
export async function deleteRow(key: RowKey, t: Target, rowId: number, meta: Meta, userId: number): Promise<{ soft: boolean }> {
  const spec = ROWS[key];
  return inTx(async (conn) => {
    const reg = await loadReg(conn, t);
    const src = await adminSourceId(conn);
    const row = await loadRow(conn, key, reg, rowId);
    const entityId = rowEntityId(key, reg.rera_id, rowId);
    const soft = "softDelete" in spec && spec.softDelete === true;
    if (soft) {
      if (row.review_status === "rejected") throw new EditError("This case is already removed.");
      await conn.query(
        "UPDATE litigation SET review_status = 'rejected', reviewed_by = ?, reviewed_at = UTC_TIMESTAMP(), review_note = ?, match_method = 'manual' WHERE id = ?",
        [userId, meta.sourceNote.slice(0, 1000), rowId],
      );
      await history(conn, spec.table, entityId, "review_status", row.review_status, "rejected", userId);
      await provenance(conn, src, spec.table, entityId, ROW_FIELD, { ...row, review_status: "rejected" }, meta, userId);
    } else {
      await conn.query(`DELETE FROM ${spec.table} WHERE id = ?`, [rowId]);
      await history(conn, spec.table, entityId, ROW_FIELD, row, null, userId);
      await conn.query("UPDATE field_provenance SET is_current = 0 WHERE entity_type = ? AND entity_id = ? AND is_current = 1", [spec.table, entityId]);
    }
    await lockSection(conn, src, key, reg, "delete", rowId, meta, userId);
    await audit(conn, userId, `project_edit.remove_${key}`, spec.table, entityId, {
      projectId: t.projectId, reraId: reg.rera_id, id: rowId, soft, deleted: row, sourceNote: meta.sourceNote,
    });
    return { soft };
  });
}

/** Review status of a case (litigation) or research finding. Pending / rejected stay hidden from the public page. */
export async function setReviewStatus(kind: "litigation" | "finding", t: Target, id: number, status: "pending" | "accepted" | "rejected", meta: Meta, userId: number) {
  return inTx(async (conn) => {
    const reg = await loadReg(conn, t);
    const src = await adminSourceId(conn);
    if (kind === "litigation") {
      const row = await loadRow(conn, "litigation", reg, id);
      if (row.review_status === status) return { changed: false };
      await conn.query(
        "UPDATE litigation SET review_status = ?, reviewed_by = ?, reviewed_at = UTC_TIMESTAMP(), review_note = ? WHERE id = ?",
        [status, userId, meta.sourceNote.slice(0, 1000), id],
      );
      await history(conn, "litigation", String(id), "review_status", row.review_status, status, userId);
      await provenance(conn, src, "litigation", String(id), "review_status", status, meta, userId);
      await lockSection(conn, src, "litigation", reg, "review", id, meta, userId);
      await audit(conn, userId, "project_edit.review_case", "litigation", String(id), { projectId: t.projectId, reraId: reg.rera_id, from: row.review_status, to: status, sourceNote: meta.sourceNote });
      return { changed: true };
    }
    const [[f]] = await conn.query<RowDataPacket[]>(
      "SELECT id, review_status FROM research_findings WHERE id = ? AND (rera_id = ? OR (developer_id IS NOT NULL AND developer_id <=> ?)) FOR UPDATE", [id, reg.rera_id, reg.developer_id ?? -1],
    );
    if (!f) throw new EditError("This finding does not belong to the registration.");
    if (f.review_status === status) return { changed: false };
    await conn.query("UPDATE research_findings SET review_status = ?, reviewed_by = ?, reviewed_at = UTC_TIMESTAMP() WHERE id = ?", [status, userId, id]);
    await history(conn, "research_findings", String(id), "review_status", f.review_status, status, userId);
    await provenance(conn, src, "research_findings", String(id), "review_status", status, meta, userId);
    await audit(conn, userId, "project_edit.review_finding", "research_findings", String(id), { projectId: t.projectId, reraId: reg.rera_id, from: f.review_status, to: status, sourceNote: meta.sourceNote });
    return { changed: true };
  });
}

/** Risk assessment after an edit (engine rules unchanged; a new version is stored only when the inputs changed). */
export async function recomputeRiskAfterEdit(reraIds: string[]): Promise<{ versions: Record<string, number>; failed: string[] }> {
  const versions: Record<string, number> = {};
  const failed: string[] = [];
  // Developer-level edits (company, CIN, promoter cases, directors) change the inputs of every registration of the
  // same developer, so re-score the siblings too - but only those that already have a stored assessment.
  const siblings = reraIds.length
    ? (await query<{ rera_id: string }>(
        `SELECT DISTINCT s.rera_id FROM rera_registrations r
           JOIN rera_registrations s ON s.developer_id = r.developer_id AND s.rera_id <> r.rera_id
           JOIN risk_assessments a ON a.rera_id = s.rera_id
          WHERE r.rera_id IN (?) AND r.developer_id IS NOT NULL`, [reraIds],
      )).map((r) => r.rera_id)
    : [];
  for (const id of [...new Set([...reraIds, ...siblings])]) {
    try {
      versions[id] = (await computeAndStoreRisk(id)).version;
    } catch (e) {
      console.error(`[project-edit] risk recompute failed for ${id}: ${(e as Error).message}`);
      failed.push(id);
    }
  }
  return { versions, failed };
}

/** Registrations of a project (for risk recompute after project-level edits). */
export async function projectReraIds(projectId: number): Promise<string[]> {
  return (await query<{ rera_id: string }>("SELECT rera_id FROM rera_registrations WHERE project_id = ?", [projectId])).map((r) => r.rera_id);
}

/* ------------------------------------------------------------------ read model for the editor */

export type EditRow = { id: number; raw: Record<string, unknown>; held: boolean; devLevel?: boolean };

export async function getEditData(projectId: number, reraIdWanted: string | null) {
  const regs = await query<{ rera_id: string; registered_name: string; status: string }>(
    "SELECT rera_id, registered_name, status FROM rera_registrations WHERE project_id = ? ORDER BY registration_date, rera_id", [projectId],
  );
  const reraId = regs.find((r) => r.rera_id === reraIdWanted)?.rera_id ?? regs[0]?.rera_id ?? null;
  if (!reraId) return { regs, reraId: null } as const;
  const [[reg], [details]] = await Promise.all([
    query<RowDataPacket>("SELECT * FROM rera_registrations WHERE rera_id = ?", [reraId]),
    query<RowDataPacket>("SELECT * FROM rera_project_details WHERE rera_id = ?", [reraId]),
  ]);
  const devId = reg.developer_id == null ? null : Number(reg.developer_id);
  const rowKeys = (Object.keys(ROWS) as RowKey[]).filter((k) => k !== "litigation");
  const [developer, litigation, findings, risk, ...rowSets] = await Promise.all([
    devId ? query<RowDataPacket>("SELECT id, legal_name, cin_or_llpin, slug FROM developers WHERE id = ?", [devId]).then((r) => r[0] ?? null) : Promise.resolve(null),
    query<RowDataPacket>(
      `SELECT * FROM litigation WHERE rera_id = ? ${devId ? "OR (rera_id IS NULL AND developer_id = ?)" : ""}
        ORDER BY review_status = 'rejected', FIELD(review_status, 'pending', 'accepted', 'rejected'), forum, filing_date DESC, id DESC LIMIT 300`,
      devId ? [reraId, devId] : [reraId],
    ),
    query<RowDataPacket>(
      `SELECT id, finding_type, nature, severity, title, detail, source_url, source_name, fetched_at, review_status FROM research_findings
        WHERE rera_id = ? ${devId ? "OR developer_id = ?" : ""} ORDER BY FIELD(review_status, 'pending', 'accepted', 'rejected'), id DESC LIMIT 200`,
      devId ? [reraId, devId] : [reraId],
    ),
    latestRisk(reraId).catch(() => null),
    ...rowKeys.map((k) => query<RowDataPacket>(`SELECT * FROM ${ROWS[k].table} WHERE rera_id = ? ORDER BY id`, [reraId])),
  ]);
  const litIds = litigation.map((l) => String(l.id));
  const heldRows = await query<{ entity_type: string; entity_id: string; field_name: string }>(
    `SELECT entity_type, entity_id, field_name FROM field_provenance
      WHERE is_current = 1 AND source_type = ? AND (entity_id = ? OR entity_id LIKE ?${devId ? " OR (entity_type = 'developers' AND entity_id = ?)" : ""}${litIds.length ? " OR (entity_type = 'litigation' AND entity_id IN (?))" : ""})`,
    [ADMIN_EDIT_SOURCE_TYPE, reraId, `${reraId}:%`, ...(devId ? [String(devId)] : []), ...(litIds.length ? [litIds] : [])],
  );
  const held = new Set(heldRows.map((h) => `${h.entity_type}|${h.entity_id}|${h.field_name}`));
  const heldCols = (table: string, entityId: string) => heldRows.filter((h) => h.entity_type === table && h.entity_id === entityId && !h.field_name.startsWith("_")).map((h) => h.field_name);
  const rows = Object.fromEntries(rowKeys.map((k, i) => [k, rowSets[i].map((r) => ({
    id: Number(r.id), raw: plain(r), held: held.has(`${ROWS[k].table}|${reraId}:${Number(r.id)}|${ROW_FIELD}`),
  }))])) as Record<Exclude<RowKey, "litigation">, EditRow[]>;
  return {
    regs,
    reraId,
    registration: plain(reg),
    details: details ? plain(details) : null,
    developer: developer ? plain(developer) : null,
    held: {
      registration: heldCols("rera_registrations", reraId),
      details: heldCols("rera_project_details", reraId),
      developer: devId ? heldCols("developers", String(devId)) : [],
    },
    rows: {
      ...rows,
      litigation: litigation.map((l) => ({ id: Number(l.id), raw: plain(l), held: held.has(`litigation|${l.id}|${ROW_FIELD}`) || held.has(`litigation|${l.id}|review_status`), devLevel: l.rera_id == null })),
    } as Record<RowKey, EditRow[]>,
    findings: findings.map((f) => ({
      id: Number(f.id), type: String(f.finding_type), title: String(f.title), detail: f.detail as string | null, severity: String(f.severity),
      sourceName: scrub(f.source_name) ?? "Source", sourceUrl: (f.source_url as string | null) ?? null, fetchedAt: f.fetched_at as string, reviewStatus: String(f.review_status),
    })),
    risk: risk ? { version: risk.version, computedAt: risk.computedAt, band: risk.report.band, score: risk.report.totalScore } : null,
  } as const;
}
export type EditData = Awaited<ReturnType<typeof getEditData>>;
