/**
 * Provenance writer. Every value the pipeline stores goes through `writeField`, which:
 *   1. records a field_provenance row (source_name, source_ref = source_url, retrieved_at, confidence class +
 *      confidence_score, extraction_method);
 *   2. MahaRERA wins: a non-MahaRERA value that disagrees with a MahaRERA/registry value on a regulated field
 *      (land area, units, carpet area, dates, promoter, status) is NOT applied; a conflict_log row with
 *      resolution 'maharera_wins' is written;
 *   3. never overwrites a verified value with a lower-confidence one: the incoming value is kept as a
 *      non-current provenance row and a conflict_log row with resolution NULL is opened for manual review;
 *   4. before any overwrite, writes the old value to record_history.
 * A null incoming value never erases an existing value (a parser miss is not evidence of absence).
 *
 * `decideWrite` is pure (unit-tested); `writeField` runs inside the caller's transaction.
 */
import type { PoolConnection, ResultSetHeader, RowDataPacket } from "@/lib/pg-compat";
import { pool } from "../db";
import { toUtcSql, type Provenance } from "./contract";
import { ADMIN_EDIT_SOURCE_TYPE } from "../dd/merge-pure";

export type ConfidenceClass = "verified" | "indicative" | "estimated" | "unavailable";
export type SourceRef = { code: string; kind: string };

export type CurrentValue = {
  value: unknown;
  source: SourceRef;
  confidenceScore: number | null;
  confidenceClass: ConfidenceClass | null;
  provenanceId: number | null;
  /** The current value was typed by an editor in Admin → Projects → [id] (source_type 'admin_edit'): never overwritten. */
  adminEdit?: boolean;
};

export type WriteAction = "insert" | "overwrite" | "unchanged" | "skip_null" | "maharera_wins" | "keep_verified";
export type WriteDecision = { action: WriteAction; reason: string };

/** Regulated fields (spec rule 2): land area, units, carpet area, dates, promoter, status. */
const REGULATED_EXACT = new Set([
  "land_area_sqm", "approved_layout_area_sqm", "permissible_builtup_sqm", "sanctioned_builtup_sqm", "rg_open_space_sqm",
  "total_units", "residential_units", "non_residential_units", "booked_units", "carpet_area_sqm", "carpet_area_sqft",
  "registration_date", "original_completion", "proposed_completion", "revised_completion",
  "proposed_completion_original", "proposed_completion_revised", "promoter_name_raw", "developer_id", "legal_name", "status",
]);
/** Child-row tables whose whole row set (field "rows") is regulated: buildings/units, unit types/carpet areas, parking. */
const REGULATED_ROW_TABLES = new Set(["rera_buildings", "rera_unit_types", "rera_parking"]);
const REGULATED_RE = /(?:^|_)(?:land_area|units|carpet_area|completion|promoter|registration_date)(?:_|$)/;

export function isRegulatedField(field: string, entity?: string): boolean {
  if (field === "rows") return entity != null && REGULATED_ROW_TABLES.has(entity);
  return REGULATED_EXACT.has(field) || REGULATED_RE.test(field);
}

/** MahaRERA itself, or the registry snapshot derived from it (sources.kind registry / registry_derived). */
export function isMahaReraSource(s: SourceRef): boolean {
  return s.kind === "registry" || s.kind === "registry_derived" || /^maharera/.test(s.code) || s.code === "askrera_csv";
}

export function confidenceClass(score: number): ConfidenceClass {
  if (score >= 0.9) return "verified";
  if (score >= 0.5) return "indicative";
  if (score > 0) return "estimated";
  return "unavailable";
}

const CLASS_SCORE: Record<ConfidenceClass, number> = { verified: 0.9, indicative: 0.6, estimated: 0.3, unavailable: 0 };

/** Comparable form: numbers as numbers (so "1487.320" == 1487.32), trimmed strings, booleans as 0/1, JSON for objects. */
export function normalizeValue(v: unknown): string | number | null {
  if (v === undefined || v === null) return null;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (typeof v === "number") return Number.isFinite(v) ? Math.round(v * 1e6) / 1e6 : null;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === "string") {
    const s = v.trim();
    if (s === "") return null;
    if (/^-?\d+(?:\.\d+)?$/.test(s)) return Math.round(Number(s) * 1e6) / 1e6;
    if (/^\d{4}-\d{2}-\d{2}(?:[ T]00:00:00(?:\.0+)?Z?)?$/.test(s)) return s.slice(0, 10);
    return s;
  }
  return JSON.stringify(v);
}

export function sameValue(a: unknown, b: unknown): boolean {
  return normalizeValue(a) === normalizeValue(b);
}

export function decideWrite(
  field: string,
  entity: string,
  current: CurrentValue | null,
  incoming: { value: unknown; source: SourceRef; confidence: number },
): WriteDecision {
  const curNull = current == null || normalizeValue(current.value) === null;
  if (normalizeValue(incoming.value) === null) {
    return curNull ? { action: "unchanged", reason: "no value either side" } : { action: "skip_null", reason: "a missing value never erases an existing one" };
  }
  if (curNull) return { action: current?.provenanceId ? "overwrite" : "insert", reason: "no current value" };
  if (sameValue(current!.value, incoming.value)) return { action: "unchanged", reason: "same value" };
  if (current!.adminEdit) return { action: "keep_verified", reason: "current value is an admin edit" };

  if (isRegulatedField(field, entity) && isMahaReraSource(current!.source) && !isMahaReraSource(incoming.source)) {
    return { action: "maharera_wins", reason: `${field} is regulated; the MahaRERA/registry value is kept` };
  }
  const curScore = current!.confidenceScore ?? (current!.confidenceClass ? CLASS_SCORE[current!.confidenceClass] : 0);
  const curVerified = current!.confidenceClass === "verified" || curScore >= 0.9;
  if (curVerified && incoming.confidence < curScore) {
    return { action: "keep_verified", reason: `current value is verified (${curScore}); incoming confidence ${incoming.confidence} is lower` };
  }
  return { action: "overwrite", reason: "incoming value replaces the current one" };
}

/* ---------------------------------------------------------------- database */

const SOURCE_ALIAS: Record<string, string> = { askrera_csv: "askrera_maharera_projects" };
type SourceRow = { id: number; code: string; kind: string; default_confidence: ConfidenceClass };
const sourceCache = new Map<string, SourceRow>();
export function resetSourceCache() {
  sourceCache.clear();
}

function kindFor(code: string): string {
  if (/^maharera/.test(code)) return "registry";
  if (/^(?:mca|ecourts|bombay_hc|nclt_ibbi|consumer_commission|igr)$/.test(code)) return "government";
  if (/^developer_site/.test(code)) return "developer_site";
  if (code === "osm") return "osm";
  return "other";
}

/**
 * The `sources` row for a source_registry code (field_provenance.source_id is NOT NULL). Known codes map to
 * existing rows (askrera_csv → askrera_maharera_projects); otherwise a row with the same code is created
 * from source_registry (INSERT IGNORE, so parallel writers converge). Runs on its own autocommit connection,
 * outside the caller's transaction, so concurrent jobs see the row as soon as it exists.
 */
export async function resolveSource(code: string): Promise<SourceRow> {
  const conn = pool();
  const c = SOURCE_ALIAS[code] ?? code;
  const hit = sourceCache.get(c);
  if (hit) return hit;
  const sel = async () => {
    const [rows] = await conn.query<RowDataPacket[]>("SELECT id, code, kind, default_confidence FROM sources WHERE code = ?", [c]);
    return rows[0] as SourceRow | undefined;
  };
  let row = await sel();
  if (!row) {
    const [reg] = await conn.query<RowDataPacket[]>("SELECT name, base_url, notes FROM source_registry WHERE code = ?", [code]);
    const name = reg[0]?.name ?? code;
    await conn.query(
      "INSERT IGNORE INTO sources (code, name, kind, url, default_confidence, notes) VALUES (?, ?, ?, ?, 'indicative', ?)",
      [c, String(name).slice(0, 200), kindFor(code), reg[0]?.base_url ?? null, `Created by the pipeline for source_registry.${code}.`],
    );
    row = await sel();
    if (!row) throw new Error(`Could not resolve source ${code}`);
  }
  sourceCache.set(c, row);
  return row;
}

export type FieldTarget = {
  table: "rera_registrations" | "rera_project_details" | "developers";
  keyColumn: "rera_id" | "id";
  keyValue: string | number;
  column: string;
  /** Where to look for an existing value when this target has none (e.g. rera_registrations for a date). Never written. */
  baseline?: FieldTarget | null;
};

export type WriteFieldInput = {
  entityType: string;
  entityId: string;
  field: string;
  value: unknown;
  /** source_registry code of the incoming value. */
  source: string;
  provenance: Provenance;
  /** Scalar column to apply the value to. */
  target?: FieldTarget | null;
  /** Custom apply (e.g. replacing child rows). Called only when the value is to be applied. */
  apply?: (conn: PoolConnection, value: unknown) => Promise<void>;
  actorId?: number | null;
};

export type WriteFieldResult = WriteDecision & { provenanceId: number | null; conflictId: number | null; historyId: number | null };

const ident = (s: string) => {
  if (!/^[a-z_][a-z0-9_]{0,63}$/.test(s)) throw new Error(`Invalid identifier ${s}`);
  return `\`${s}\``;
};

const dbValue = (v: unknown) => (typeof v === "boolean" ? (v ? 1 : 0) : v !== null && typeof v === "object" ? JSON.stringify(v) : v);
const text = (v: unknown, max: number) => {
  if (v == null) return null;
  const s = typeof v === "string" ? v : JSON.stringify(v);
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
};

async function currentValue(conn: PoolConnection, input: WriteFieldInput): Promise<CurrentValue | null> {
  const [rows] = await conn.query<RowDataPacket[]>(
    `SELECT fp.id, fp.value_json, fp.confidence, fp.confidence_score, fp.source_type, s.code, s.kind
     FROM field_provenance fp JOIN sources s ON s.id = fp.source_id
     WHERE fp.entity_type = ? AND fp.entity_id = ? AND fp.field_name = ? AND fp.is_current = 1
     ORDER BY fp.id DESC LIMIT 1`,
    [input.entityType, input.entityId, input.field],
  );
  if (rows.length) {
    const r = rows[0];
    return {
      value: r.value_json == null ? null : JSON.parse(r.value_json),
      source: { code: r.code, kind: r.kind },
      confidenceScore: r.confidence_score == null ? null : Number(r.confidence_score),
      confidenceClass: r.confidence,
      provenanceId: Number(r.id),
      adminEdit: r.source_type === ADMIN_EDIT_SOURCE_TYPE,
    };
  }
  for (let t = input.target ?? null; t; t = t.baseline ?? null) {
    const b = await baselineValue(conn, t);
    if (b) return b;
  }
  return null;
}

/** The value already in a table (e.g. the registry import), attributed to the row's own source when it has one. */
async function baselineValue(conn: PoolConnection, t: FieldTarget): Promise<CurrentValue | null> {
  const srcCol = t.table === "rera_registrations" ? "source_id" : t.table === "developers" ? "primary_source_id" : null;
  const [vals] = await conn.query<RowDataPacket[]>(
    `SELECT t.${ident(t.column)} AS v${srcCol ? `, s.code, s.kind, s.default_confidence` : ""}
     FROM ${ident(t.table)} t ${srcCol ? `LEFT JOIN sources s ON s.id = t.${ident(srcCol)}` : ""}
     WHERE t.${ident(t.keyColumn)} = ?`,
    [t.keyValue],
  );
  if (!vals.length || vals[0].v == null) return null;
  const v = vals[0];
  const cls = (v.default_confidence ?? "indicative") as ConfidenceClass;
  return {
    value: v.v,
    source: v.code ? { code: v.code, kind: v.kind } : { code: "unknown", kind: "other" },
    confidenceScore: cls === "verified" ? 0.95 : CLASS_SCORE[cls],
    confidenceClass: cls,
    provenanceId: null,
  };
}

async function applyTarget(conn: PoolConnection, t: FieldTarget, value: unknown) {
  if (t.table === "rera_project_details") {
    await conn.query(
      `INSERT INTO rera_project_details (rera_id, ${ident(t.column)}) VALUES (?, ?) ON DUPLICATE KEY UPDATE ${ident(t.column)} = VALUES(${ident(t.column)})`,
      [t.keyValue, dbValue(value)],
    );
  } else {
    await conn.query(`UPDATE ${ident(t.table)} SET ${ident(t.column)} = ? WHERE ${ident(t.keyColumn)} = ?`, [dbValue(value), t.keyValue]);
  }
}

export async function writeField(conn: PoolConnection, input: WriteFieldInput): Promise<WriteFieldResult> {
  const src = await resolveSource(input.source);
  const incomingRef: SourceRef = { code: input.source, kind: src.kind };
  const current = await currentValue(conn, input);
  const decision = decideWrite(input.field, input.entityType, current, { value: input.value, source: incomingRef, confidence: input.provenance.confidence });
  const out: WriteFieldResult = { ...decision, provenanceId: null, conflictId: null, historyId: null };
  if (decision.action === "unchanged" || decision.action === "skip_null") return out;

  const applied = decision.action === "insert" || decision.action === "overwrite";
  const p = input.provenance;
  const [ins] = await conn.query<ResultSetHeader>(
    `INSERT INTO field_provenance (entity_type, entity_id, field_name, value_json, source_id, source_name, source_ref, retrieved_at,
       confidence, confidence_score, extraction_method, is_current)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      input.entityType, input.entityId, input.field, JSON.stringify(input.value ?? null), src.id, p.source_name.slice(0, 200),
      p.source_url || null, toUtcSql(p.fetched_at), confidenceClass(p.confidence), Math.round(p.confidence * 100) / 100,
      p.extraction_method, applied ? 1 : 0,
    ],
  );
  out.provenanceId = ins.insertId;

  if (applied) {
    if (current && normalizeValue(current.value) !== null) {
      const [h] = await conn.query<ResultSetHeader>(
        "INSERT INTO record_history (entity, entity_id, field, old_value, new_value, source, changed_by) VALUES (?, ?, ?, ?, ?, ?, ?)",
        [input.entityType, input.entityId, input.field, text(current.value, 2000), text(input.value, 2000), input.source, input.actorId ?? null],
      );
      out.historyId = h.insertId;
    }
    if (current?.provenanceId) {
      await conn.query("UPDATE field_provenance SET is_current = 0, superseded_by = ? WHERE id = ?", [ins.insertId, current.provenanceId]);
    }
    if (input.apply) await input.apply(conn, input.value);
    else if (input.target) await applyTarget(conn, input.target, input.value);
    return out;
  }

  const [c] = await conn.query<ResultSetHeader>(
    `INSERT INTO conflict_log (entity, entity_id, field, value_a, source_a, value_b, source_b, resolution, resolved_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      input.entityType, input.entityId, input.field.slice(0, 64), text(current!.value, 1000), current!.source.code,
      text(input.value, 1000), input.source, decision.action === "maharera_wins" ? "maharera_wins" : null,
      decision.action === "maharera_wins" ? toUtcSql(new Date()) : null,
    ],
  );
  out.conflictId = c.insertId;
  return out;
}
