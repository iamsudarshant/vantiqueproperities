import "server-only";
import type { PoolConnection, ResultSetHeader, RowDataPacket } from "@/lib/pg-compat";
import { pool, query } from "../db";
import {
  crossCheck, DETAIL_FIELDS, merge, normalizeReraId, validateAgents, validateBuildings, validateDetails, validateParking, validateProfessionals,
  validateUnitTypes, type AgentInput, type BuildingInput, type DetailField, type DetailsInput, type Issues, type ParkingInput,
  type ProfessionalInput, type UnitTypeInput,
} from "./validate";

/**
 * RERA core service (Agent A of prompt/rera_enrichment_multi_agent_prompt.md).
 *
 * MahaRERA project pages cannot be fetched automatically (no public API, robots.txt 403; spec rules 5–6), so values are
 * captured by editors from the official page (or supplied by the owner) and written here. Every write:
 *   - records field_provenance (source_name, source_ref = page URL or note, confidence_score, extraction_method, retrieved_at UTC),
 *   - writes the previous value to record_history before changing it,
 *   - writes audit_log,
 *   - applies "MahaRERA wins": a captured value overrides a value from any other source; the disagreement goes to
 *     conflict_log (resolution 'maharera_wins'). The AskRera registry snapshot (rera_registrations) is compared, not edited.
 * All functions are keyed by rera_id and are idempotent (re-saving identical values changes nothing but the fetch time).
 */

export const MAHARERA_SOURCE_CODE = "maharera_portal";
export const MAHARERA_SOURCE_NAME = "MahaRERA project page";
export const MAHARERA_PORTAL_URL = "https://maharerait.maharashtra.gov.in/";
export const DEFAULT_CONFIDENCE = 0.9;

export type ExtractionMethod = "html" | "api" | "pdf_text" | "pdf_ocr" | "manual";
export type CaptureMeta = {
  /** Required: what the editor looked at (e.g. "MahaRERA page, Building details tab, viewed 17/11/2026"). */
  sourceNote: string;
  /** Official page URL if the editor has one. Stored as field_provenance.source_ref (else the note is). */
  sourceUrl?: string | null;
  /** 0–1. Default 0.9 (read from the official page by an editor). */
  confidence?: number;
  /** Default 'MahaRERA project page'. */
  sourceName?: string;
  extractionMethod?: ExtractionMethod;
  userId: number | null;
  /** Location candidate options (details only). */
  locationSourceRef?: string;
  locationScore?: number;
};

export type SaveResult = { inserted: number; updated: number; deleted: number; unchanged: number; conflicts: number; warnings: string[] };

export class ValidationError extends Error {
  constructor(public issues: Issues) {
    super(issues.errors.join(" "));
    this.name = "ValidationError";
  }
}

export type Ctx = {
  reraId: string;
  sourceId: number;
  sourceName: string;
  sourceRef: string;
  score: number;
  confidence: "verified" | "indicative";
  method: ExtractionMethod;
  userId: number | null;
  note: string;
  conflicts: number;
};

export type Registration = {
  rera_id: string; project_id: number | null; registered_name: string; developer_id: number | null; promoter_name_raw: string | null;
  project_type: string | null; status: string; original_completion: string | null; proposed_completion: string | null; total_units: number | null;
  snapshot_as_of: string; raw_district: string | null; raw_taluka: string | null; pincode: string | null; registration_date: string | null;
  project_type_raw: string | null;
};

/* ---------------------------------------------------------------------------------------------------------------- */
/* Plumbing                                                                                                          */
/* ---------------------------------------------------------------------------------------------------------------- */

export async function inTx<T>(fn: (c: PoolConnection) => Promise<T>, conn?: PoolConnection): Promise<T> {
  if (conn) return fn(conn);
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

export async function mahareraSourceId(conn: PoolConnection): Promise<number> {
  const [[s]] = await conn.query<RowDataPacket[]>("SELECT id FROM sources WHERE code = ?", [MAHARERA_SOURCE_CODE]);
  if (!s) throw new Error("Source 'maharera_portal' is missing; run migration 014 (npm run db:migrate).");
  return Number(s.id);
}

export async function makeCtx(conn: PoolConnection, reraId: string, meta: CaptureMeta): Promise<Ctx> {
  const note = String(meta.sourceNote ?? "").trim();
  if (note.length < 5) throw new ValidationError({ errors: ["Add a source note (what you looked at on the MahaRERA page, and when)."], warnings: [] });
  const url = String(meta.sourceUrl ?? "").trim();
  if (url && !/^https?:\/\/\S+$/i.test(url)) throw new ValidationError({ errors: ["Source URL must start with http:// or https://."], warnings: [] });
  const score = meta.confidence ?? DEFAULT_CONFIDENCE;
  if (!(score >= 0 && score <= 1)) throw new ValidationError({ errors: ["Confidence must be between 0 and 1."], warnings: [] });
  return {
    reraId,
    sourceId: await mahareraSourceId(conn),
    sourceName: (meta.sourceName ?? MAHARERA_SOURCE_NAME).slice(0, 200),
    sourceRef: (url || note).slice(0, 1000),
    score: Math.round(score * 100) / 100,
    confidence: score >= 0.9 ? "verified" : "indicative",
    method: meta.extractionMethod ?? "manual",
    userId: meta.userId,
    note: note.slice(0, 1000),
    conflicts: 0,
  };
}

export async function loadRegistration(conn: PoolConnection, reraIdRaw: string, lock = true): Promise<Registration> {
  const reraId = normalizeReraId(reraIdRaw);
  if (!reraId) throw new ValidationError({ errors: [`"${reraIdRaw}" is not a MahaRERA project number (P5 + 10 digits).`], warnings: [] });
  const [[r]] = await conn.query<RowDataPacket[]>(
    `SELECT rera_id, project_id, registered_name, developer_id, promoter_name_raw, project_type, project_type_raw, status, original_completion,
            proposed_completion, total_units, snapshot_as_of, raw_district, raw_taluka, pincode, registration_date
       FROM rera_registrations WHERE rera_id = ?${lock ? " FOR UPDATE" : ""}`,
    [reraId],
  );
  if (!r) throw new ValidationError({ errors: [`RERA ID ${reraId} is not in the registry. Import the registry snapshot first.`], warnings: [] });
  return {
    ...(r as Registration),
    project_id: r.project_id == null ? null : Number(r.project_id),
    developer_id: r.developer_id == null ? null : Number(r.developer_id),
    total_units: r.total_units == null ? null : Number(r.total_units),
  };
}

export async function audit(conn: PoolConnection, ctx: Ctx, action: string, diff: unknown) {
  await conn.query("INSERT INTO audit_log (actor_id, action, entity_type, entity_id, diff_json) VALUES (?, ?, 'rera_registration', ?, ?)", [
    ctx.userId, action, ctx.reraId, JSON.stringify(diff),
  ]);
}

const str = (v: unknown): string | null => (v == null ? null : typeof v === "object" ? JSON.stringify(v) : String(v));

export async function history(conn: PoolConnection, ctx: Ctx, entity: string, entityId: string, field: string, oldV: unknown, newV: unknown) {
  await conn.query(
    "INSERT INTO record_history (entity, entity_id, field, old_value, new_value, source, changed_by) VALUES (?, ?, ?, ?, ?, ?, ?)",
    [entity, entityId, field, str(oldV)?.slice(0, 2000) ?? null, str(newV)?.slice(0, 2000) ?? null, ctx.sourceName, ctx.userId],
  );
}

type ProvRow = { id: number; source_id: number; source_name: string | null; source_ref: string | null };

async function currentProv(conn: PoolConnection, entityType: string, entityId: string, field: string): Promise<ProvRow | null> {
  const [[p]] = await conn.query<RowDataPacket[]>(
    `SELECT id, source_id, source_name, source_ref FROM field_provenance
      WHERE entity_type = ? AND entity_id = ? AND field_name = ? AND is_current = 1 ORDER BY id DESC LIMIT 1`,
    [entityType, entityId, field],
  );
  return p ? { id: Number(p.id), source_id: Number(p.source_id), source_name: p.source_name, source_ref: p.source_ref } : null;
}

/** Record provenance. Unchanged value from the same source → refresh retrieved_at; otherwise supersede and insert. */
export async function writeProv(conn: PoolConnection, ctx: Ctx, entityType: string, entityId: string, field: string, value: unknown, changed: boolean) {
  const cur = await currentProv(conn, entityType, entityId, field);
  if (!changed && cur && cur.source_id === ctx.sourceId && cur.source_name === ctx.sourceName) {
    await conn.query(
      `UPDATE field_provenance SET retrieved_at = UTC_TIMESTAMP(), source_ref = ?, confidence_score = ?, confidence = ?, extraction_method = ?,
              verified_by = COALESCE(?, verified_by), verified_at = IF(? IS NULL, verified_at, UTC_TIMESTAMP()) WHERE id = ?`,
      [ctx.sourceRef, ctx.score, ctx.confidence, ctx.method, ctx.userId, ctx.userId, cur.id],
    );
    return;
  }
  const [res] = await conn.query<ResultSetHeader>(
    `INSERT INTO field_provenance (entity_type, entity_id, field_name, value_json, source_id, source_name, source_ref, retrieved_at,
                                   verified_at, verified_by, confidence, confidence_score, extraction_method)
     VALUES (?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(), IF(? IS NULL, NULL, UTC_TIMESTAMP()), ?, ?, ?, ?)`,
    [entityType, entityId, field, JSON.stringify(value ?? null), ctx.sourceId, ctx.sourceName, ctx.sourceRef, ctx.userId, ctx.userId,
      ctx.confidence, ctx.score, ctx.method],
  );
  await conn.query(
    `UPDATE field_provenance SET is_current = 0, superseded_by = ?
      WHERE entity_type = ? AND entity_id = ? AND field_name = ? AND is_current = 1 AND id <> ?`,
    [res.insertId, entityType, entityId, field, res.insertId],
  );
}

/** conflict_log row (deduplicated on the same pair of values). */
async function logConflict(
  conn: PoolConnection, ctx: Ctx, entity: string, entityId: string, field: string, valueA: unknown, valueB: unknown, sourceB: string,
  resolution: "maharera_wins" | "manual" = "maharera_wins",
) {
  const a = str(valueA)?.slice(0, 1000) ?? null, b = str(valueB)?.slice(0, 1000) ?? null;
  const [[dup]] = await conn.query<RowDataPacket[]>(
    "SELECT id FROM conflict_log WHERE entity = ? AND entity_id = ? AND field = ? AND value_a <=> ? AND value_b <=> ? LIMIT 1",
    [entity, entityId, field, a, b],
  );
  if (dup) return;
  await conn.query(
    `INSERT INTO conflict_log (entity, entity_id, field, value_a, source_a, value_b, source_b, resolution, resolved_by, resolved_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, IF(? = 'maharera_wins', UTC_TIMESTAMP(), NULL))`,
    [entity, entityId, field, a, ctx.sourceName, b, sourceB.slice(0, 200), resolution, resolution === "maharera_wins" ? ctx.userId : null, resolution],
  );
  ctx.conflicts++;
}

/** A value currently held from a non-MahaRERA source is being overridden → log it (MahaRERA wins). */
async function overrideCheck(conn: PoolConnection, ctx: Ctx, entityType: string, entityId: string, field: string, oldV: unknown, newV: unknown) {
  if (oldV == null) return;
  const prov = await currentProv(conn, entityType, entityId, field);
  if (prov && prov.source_id !== ctx.sourceId) {
    await logConflict(conn, ctx, entityType, entityId, field, newV, oldV, prov.source_name ?? `source #${prov.source_id}`);
  }
}

/* ---------------------------------------------------------------------------------------------------------------- */
/* Value normalisation                                                                                               */
/* ---------------------------------------------------------------------------------------------------------------- */

const NUM_FIELDS = new Set(["land_area_sqm", "approved_layout_area_sqm", "permissible_builtup_sqm", "sanctioned_builtup_sqm", "rg_open_space_sqm",
  "latitude", "longitude", "carpet_area_sqm"]);
const INT_FIELDS = new Set(["extension_count", "sanctioned_floors", "habitable_floors", "residential_units", "non_residential_units", "total_units",
  "booked_units", "two_wheeler", "four_wheeler", "total", "allotted"]);
const BOOL_FIELDS = new Set(["litigation_declared", "investor_other_than_promoter", "has_financial_encumbrance"]);
const DATE_FIELDS = new Set(["original_completion", "revised_completion"]);

/** Canonical comparable value for a column (DB strings, numbers and booleans all normalise to the same thing). */
export function norm(field: string, v: unknown): string | number | null {
  if (v === undefined || v === null || v === "") return null;
  if (BOOL_FIELDS.has(field)) return v === true || v === 1 || v === "1" ? 1 : 0;
  if (NUM_FIELDS.has(field) || INT_FIELDS.has(field)) {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  if (DATE_FIELDS.has(field)) return String(v).slice(0, 10);
  if (field === "last_rera_update") {
    const s = String(v).trim();
    return s.length === 10 ? `${s} 00:00:00` : s.length === 16 ? `${s}:00` : s.slice(0, 19);
  }
  const s = String(v).trim().replace(/\s+/g, " ");
  return s === "" ? null : s;
}

const same = (a: unknown, b: unknown) => a === b || (a != null && b != null && String(a) === String(b));

/* ---------------------------------------------------------------------------------------------------------------- */
/* Details                                                                                                           */
/* ---------------------------------------------------------------------------------------------------------------- */

const MMR_BOX = { latMin: 18.0, latMax: 20.5, lngMin: 72.0, lngMax: 74.0 };

/**
 * Upsert project-level details. `undefined` fields are left as they are; `null` clears a value (history is kept).
 * New coordinates are NOT written to projects.lat/lng: they become a location_candidates row for Admin → Location review.
 */
export async function upsertDetails(reraIdRaw: string, input: DetailsInput, meta: CaptureMeta, conn?: PoolConnection): Promise<SaveResult> {
  const issues = validateDetails(input);
  if (issues.errors.length) throw new ValidationError(issues);
  return inTx(async (c) => {
    const reg = await loadRegistration(c, reraIdRaw);
    const ctx = await makeCtx(c, reg.rera_id, meta);
    const [[cur]] = await c.query<RowDataPacket[]>("SELECT * FROM rera_project_details WHERE rera_id = ? FOR UPDATE", [reg.rera_id]);
    if (!cur) await c.query("INSERT INTO rera_project_details (rera_id) VALUES (?)", [reg.rera_id]);
    // Validate the merged record too (e.g. revised date saved now vs original saved earlier).
    const merged: Record<string, unknown> = {};
    for (const f of DETAIL_FIELDS) {
      const v = norm(f, input[f] !== undefined ? input[f] : cur?.[f]);
      merged[f] = v == null ? null : BOOL_FIELDS.has(f) ? v === 1 : v;
    }
    const mergedIssues = validateDetails(merged as DetailsInput);
    if (mergedIssues.errors.length) throw new ValidationError(mergedIssues);

    const res: SaveResult = { inserted: cur ? 0 : 1, updated: 0, deleted: 0, unchanged: 0, conflicts: 0, warnings: [...issues.warnings] };
    const sets: string[] = [], vals: unknown[] = [];
    const changes: { field: DetailField; before: unknown; after: unknown }[] = [];
    for (const f of DETAIL_FIELDS) {
      if (input[f] === undefined) continue;
      const newV = norm(f, input[f]);
      const oldV = norm(f, cur?.[f]);
      const changed = !same(newV, oldV);
      if (changed) {
        await overrideCheck(c, ctx, "rera_project_details", reg.rera_id, f, oldV, newV);
        await history(c, ctx, "rera_project_details", reg.rera_id, f, oldV, newV);
        sets.push(`\`${f}\` = ?`);
        vals.push(newV);
        changes.push({ field: f, before: oldV, after: newV });
        res.updated++;
      } else res.unchanged++;
      if (newV != null || changed) await writeProv(c, ctx, "rera_project_details", reg.rera_id, f, newV, changed);
    }
    if (sets.length) await c.query(`UPDATE rera_project_details SET ${sets.join(", ")} WHERE rera_id = ?`, [...vals, reg.rera_id]);

    // MahaRERA wins over the AskRera registry snapshot: log disagreements (the snapshot table is owned by the importer).
    const snapshot = `AskRera registry snapshot (as of ${String(reg.snapshot_as_of).slice(0, 10)})`;
    if (merged.original_completion && reg.original_completion && String(merged.original_completion) !== String(reg.original_completion).slice(0, 10)) {
      await logConflict(c, ctx, "rera_registration", reg.rera_id, "original_completion", merged.original_completion, String(reg.original_completion).slice(0, 10), snapshot);
    }
    if (merged.revised_completion && reg.proposed_completion && String(merged.revised_completion) !== String(reg.proposed_completion).slice(0, 10)) {
      await logConflict(c, ctx, "rera_registration", reg.rera_id, "proposed_completion", merged.revised_completion, String(reg.proposed_completion).slice(0, 10), snapshot);
    }

    // Coordinates → Location review (never projects.lat/lng directly).
    let locationCandidate: string | null = null;
    const latChanged = changes.some((x) => x.field === "latitude" || x.field === "longitude");
    if ((latChanged || meta.locationSourceRef) && merged.latitude != null && merged.longitude != null) {
      locationCandidate = await proposeLocation(c, ctx, reg, Number(merged.latitude), Number(merged.longitude), meta);
      if (locationCandidate) res.warnings.push(locationCandidate);
    }

    res.conflicts = ctx.conflicts;
    await audit(c, ctx, "rera.capture_details", { sourceNote: ctx.note, sourceRef: ctx.sourceRef, confidence: ctx.score, changes, warnings: res.warnings, conflicts: ctx.conflicts });
    return res;
  }, conn);
}

async function proposeLocation(c: PoolConnection, ctx: Ctx, reg: Registration, lat: number, lng: number, meta: CaptureMeta): Promise<string | null> {
  if (!reg.project_id) return "Coordinates saved; no linked project, so no location candidate was created.";
  if (lat < MMR_BOX.latMin || lat > MMR_BOX.latMax || lng < MMR_BOX.lngMin || lng > MMR_BOX.lngMax) {
    return "Coordinates saved; they are outside the MMR map area, so no location candidate was created.";
  }
  const ref = (meta.locationSourceRef ?? `MahaRERA page ${reg.rera_id} (${lat}, ${lng})`).slice(0, 1000);
  const score = meta.locationScore ?? Math.min(ctx.score, 0.95);
  // Same project + source_ref already proposed (uq_lc_project_ref) → nothing to do. (mysql2 sets FOUND_ROWS, so an
  // "ON DUPLICATE KEY UPDATE id = id" would also report 1 affected row; check explicitly instead.)
  const [[exists]] = await c.query<RowDataPacket[]>("SELECT id FROM location_candidates WHERE project_id = ? AND source_ref = ?", [reg.project_id, ref]);
  if (exists) return null;
  await c.query<ResultSetHeader>(
    `INSERT INTO location_candidates (project_id, lat, lng, method, score, evidence_json, source_id, source_ref)
     VALUES (?, ?, ?, 'admin', ?, ?, ?, ?) ON DUPLICATE KEY UPDATE id = id`,
    [reg.project_id, Math.round(lat * 1e6) / 1e6, Math.round(lng * 1e6) / 1e6, score,
      JSON.stringify({ osmName: `MahaRERA page lat/long (${reg.rera_id})`, method: "maharera_page", reraId: reg.rera_id, latRaw: lat, lngRaw: lng, sourceName: ctx.sourceName, note: ctx.note, postcodeMatch: null, candidatesForKey: 1 }),
      ctx.sourceId, ref],
  );
  return "Coordinates sent to Location review as a candidate pin (the public map is unchanged until approved).";
}

/* ---------------------------------------------------------------------------------------------------------------- */
/* Row collections (buildings, unit types, parking, professionals, agents)                                           */
/* ---------------------------------------------------------------------------------------------------------------- */

type RowSpec = { table: string; entity: string; fields: readonly string[]; key: readonly string[]; action: string };

const SPECS = {
  buildings: {
    table: "rera_buildings", entity: "rera_buildings", action: "rera.capture_buildings",
    fields: ["building_name", "wing", "sanctioned_floors", "habitable_floors", "residential_units", "non_residential_units", "total_units", "cc_issued_upto", "oc_status"],
    key: ["building_name", "wing"],
  },
  unitTypes: {
    table: "rera_unit_types", entity: "rera_unit_types", action: "rera.capture_unit_types",
    fields: ["building_name", "apartment_type", "carpet_area_sqm", "total_units", "booked_units"],
    key: ["building_name", "apartment_type", "carpet_area_sqm"],
  },
  parking: {
    table: "rera_parking", entity: "rera_parking", action: "rera.capture_parking",
    fields: ["building_name", "parking_type", "two_wheeler", "four_wheeler", "total", "allotted"],
    key: ["building_name", "parking_type"],
  },
  professionals: {
    table: "rera_professionals", entity: "rera_professionals", action: "rera.capture_professionals",
    fields: ["role", "name", "registration_no"], key: ["role", "name"],
  },
  agents: {
    table: "rera_agents", entity: "rera_agents", action: "rera.capture_agents",
    fields: ["agent_name", "agent_rera_no"], key: ["agent_name"],
  },
} as const satisfies Record<string, RowSpec>;
export type RowSection = keyof typeof SPECS;
export const ROW_SECTIONS = Object.keys(SPECS) as RowSection[];

const keyOf = (spec: RowSpec, r: Record<string, unknown>) => spec.key.map((k) => String(norm(k, r[k]) ?? "").toLowerCase()).join("|");

type RowsOptions = {
  /** true: the submitted list is the whole section (rows not submitted are deleted, with history). false: add/update only. */
  replace: boolean;
};

async function upsertRows(c: PoolConnection, spec: RowSpec, reg: Registration, ctx: Ctx, rows: Record<string, unknown>[], opt: RowsOptions, res: SaveResult) {
  const [existing] = await c.query<RowDataPacket[]>(`SELECT id, ${spec.fields.map((f) => `\`${f}\``).join(", ")} FROM ${spec.table} WHERE rera_id = ? ORDER BY id FOR UPDATE`, [reg.rera_id]);
  const matched = new Set<number>();
  const changes: unknown[] = [];
  for (const row of rows) {
    const id = row.id == null || row.id === "" ? null : Number(row.id);
    let hit: RowDataPacket | undefined;
    if (id != null) {
      hit = existing.find((e) => Number(e.id) === id);
      if (!hit) throw new ValidationError({ errors: [`Row #${id} does not belong to ${reg.rera_id} (reload the page).`], warnings: [] });
    } else {
      const k = keyOf(spec, row);
      hit = existing.find((e) => !matched.has(Number(e.id)) && keyOf(spec, e) === k);
    }
    if (hit) {
      const rowId = Number(hit.id);
      if (matched.has(rowId)) throw new ValidationError({ errors: [`Row #${rowId} was submitted twice.`], warnings: [] });
      matched.add(rowId);
      const entityId = `${reg.rera_id}:${rowId}`;
      const sets: string[] = [], vals: unknown[] = [];
      const diff: Record<string, [unknown, unknown]> = {};
      for (const f of spec.fields) {
        const newV = norm(f, row[f]);
        const oldV = norm(f, hit[f]);
        const changed = !same(newV, oldV);
        if (changed) {
          await overrideCheck(c, ctx, spec.entity, entityId, f, oldV, newV);
          await history(c, ctx, spec.entity, entityId, f, oldV, newV);
          sets.push(`\`${f}\` = ?`);
          vals.push(newV);
          diff[f] = [oldV, newV];
        }
        if (newV != null || changed) await writeProv(c, ctx, spec.entity, entityId, f, newV, changed);
      }
      if (sets.length) {
        await c.query(`UPDATE ${spec.table} SET ${sets.join(", ")} WHERE id = ?`, [...vals, rowId]);
        res.updated++;
        changes.push({ op: "update", id: rowId, diff });
      } else res.unchanged++;
    } else {
      const vals = spec.fields.map((f) => norm(f, row[f]));
      const [ins] = await c.query<ResultSetHeader>(
        `INSERT INTO ${spec.table} (rera_id, ${spec.fields.map((f) => `\`${f}\``).join(", ")}) VALUES (?, ${spec.fields.map(() => "?").join(", ")})`,
        [reg.rera_id, ...vals],
      );
      const entityId = `${reg.rera_id}:${ins.insertId}`;
      matched.add(ins.insertId);
      for (const [i, f] of spec.fields.entries()) if (vals[i] != null) await writeProv(c, ctx, spec.entity, entityId, f, vals[i], true);
      res.inserted++;
      changes.push({ op: "insert", id: ins.insertId, row: Object.fromEntries(spec.fields.map((f, i) => [f, vals[i]])) });
    }
  }
  if (opt.replace) {
    for (const e of existing) {
      const rowId = Number(e.id);
      if (matched.has(rowId)) continue;
      const entityId = `${reg.rera_id}:${rowId}`;
      const old = Object.fromEntries(spec.fields.map((f) => [f, norm(f, e[f])]));
      await history(c, ctx, spec.entity, entityId, "_row", old, null);
      await c.query(`DELETE FROM ${spec.table} WHERE id = ?`, [rowId]);
      await c.query("UPDATE field_provenance SET is_current = 0 WHERE entity_type = ? AND entity_id = ? AND is_current = 1", [spec.entity, entityId]);
      res.deleted++;
      changes.push({ op: "delete", id: rowId, row: old });
    }
  }
  return changes;
}

async function saveSection(
  section: RowSection, reraIdRaw: string, rows: Record<string, unknown>[], meta: CaptureMeta, opt: RowsOptions, issues: Issues, conn?: PoolConnection,
): Promise<SaveResult> {
  if (issues.errors.length) throw new ValidationError(issues);
  if (rows.length > 500) throw new ValidationError({ errors: ["At most 500 rows per section."], warnings: [] });
  const spec: RowSpec = SPECS[section];
  return inTx(async (c) => {
    const reg = await loadRegistration(c, reraIdRaw);
    const ctx = await makeCtx(c, reg.rera_id, meta);
    const res: SaveResult = { inserted: 0, updated: 0, deleted: 0, unchanged: 0, conflicts: 0, warnings: [...issues.warnings] };
    const changes = await upsertRows(c, spec, reg, ctx, rows, opt, res);

    // Cross-checks after the write (whole project).
    const [bRows] = await c.query<RowDataPacket[]>("SELECT building_name, total_units FROM rera_buildings WHERE rera_id = ?", [reg.rera_id]);
    const [uRows] = await c.query<RowDataPacket[]>("SELECT apartment_type, total_units FROM rera_unit_types WHERE rera_id = ?", [reg.rera_id]);
    const b = bRows.map((r) => ({ building_name: String(r.building_name), total_units: r.total_units == null ? null : Number(r.total_units) }));
    const u = uRows.map((r) => ({ apartment_type: String(r.apartment_type), total_units: r.total_units == null ? null : Number(r.total_units) }));
    if (section === "buildings" || section === "unitTypes") res.warnings.push(...crossCheck(b, u, reg.total_units));
    if (section === "buildings" && b.length && b.every((x) => x.total_units != null) && reg.total_units != null) {
      const sum = b.reduce((s, x) => s + (x.total_units ?? 0), 0);
      if (sum !== reg.total_units) {
        await logConflict(c, ctx, "rera_registration", reg.rera_id, "total_units", sum, reg.total_units, `AskRera registry snapshot (as of ${String(reg.snapshot_as_of).slice(0, 10)})`);
      }
    }
    res.conflicts = ctx.conflicts;
    await audit(c, ctx, spec.action, { sourceNote: ctx.note, sourceRef: ctx.sourceRef, confidence: ctx.score, replace: opt.replace, changes, warnings: res.warnings, conflicts: ctx.conflicts });
    return res;
  }, conn);
}

const clean = <T extends object>(rows: T[]) => rows.map((r) => r as unknown as Record<string, unknown>);

export async function upsertBuildings(reraId: string, rows: BuildingInput[], meta: CaptureMeta, opt: RowsOptions = { replace: true }, conn?: PoolConnection) {
  return saveSection("buildings", reraId, clean(rows), meta, opt, validateBuildings(rows), conn);
}

export async function upsertUnitTypes(reraId: string, rows: UnitTypeInput[], meta: CaptureMeta, opt: RowsOptions = { replace: true }, conn?: PoolConnection) {
  const [reg] = await query<{ project_type: string | null }>("SELECT project_type FROM rera_registrations WHERE rera_id = ?", [normalizeReraId(reraId) ?? ""]);
  return saveSection("unitTypes", reraId, clean(rows), meta, opt, validateUnitTypes(rows, reg?.project_type ?? null), conn);
}

export async function upsertParking(reraId: string, rows: ParkingInput[], meta: CaptureMeta, opt: RowsOptions = { replace: true }, conn?: PoolConnection) {
  return saveSection("parking", reraId, clean(rows), meta, opt, validateParking(rows), conn);
}

export async function upsertProfessionals(reraId: string, rows: ProfessionalInput[], meta: CaptureMeta, opt: RowsOptions = { replace: true }, conn?: PoolConnection) {
  return saveSection("professionals", reraId, clean(rows), meta, opt, validateProfessionals(rows), conn);
}

export async function upsertAgents(reraId: string, rows: AgentInput[], meta: CaptureMeta, opt: RowsOptions = { replace: true }, conn?: PoolConnection) {
  return saveSection("agents", reraId, clean(rows), meta, opt, validateAgents(rows), conn);
}

/**
 * Link the registration's promoter (rera_registrations.developer_id) in promoter_projects. Promoter/director enrichment
 * belongs to Agents C/D; this only records the MahaRERA-stated link.
 */
export async function linkPromoter(reraIdRaw: string, expectedLegalName: string, meta: CaptureMeta, conn?: PoolConnection): Promise<{ developerId: number | null; linked: boolean }> {
  return inTx(async (c) => {
    const reg = await loadRegistration(c, reraIdRaw);
    const ctx = await makeCtx(c, reg.rera_id, meta);
    if (!reg.developer_id) return { developerId: null, linked: false };
    const [[d]] = await c.query<RowDataPacket[]>("SELECT legal_name FROM developers WHERE id = ?", [reg.developer_id]);
    if (!d || String(d.legal_name).trim().toUpperCase() !== expectedLegalName.trim().toUpperCase()) {
      await logConflict(c, ctx, "rera_registration", reg.rera_id, "promoter", expectedLegalName, d?.legal_name ?? null, "developers (registry import)", "manual");
      return { developerId: reg.developer_id, linked: false };
    }
    const [r] = await c.query<ResultSetHeader>("INSERT IGNORE INTO promoter_projects (developer_id, rera_id, role) VALUES (?, ?, 'promoter')", [reg.developer_id, reg.rera_id]);
    await writeProv(c, ctx, "promoter_projects", `${reg.developer_id}:${reg.rera_id}`, "role", "promoter", r.affectedRows === 1);
    if (r.affectedRows === 1) await audit(c, ctx, "rera.link_promoter", { developerId: reg.developer_id, legalName: d.legal_name });
    return { developerId: reg.developer_id, linked: true };
  }, conn);
}

/* ---------------------------------------------------------------------------------------------------------------- */
/* Reads (admin UI)                                                                                                  */
/* ---------------------------------------------------------------------------------------------------------------- */

const n = (v: unknown) => (v == null ? null : Number(v));

export const REGISTRATION_STATUSES = ["ongoing", "ongoing_extended", "completed", "lapsed", "deregistered", "abeyance", "unknown"] as const;
export const REGISTRATION_SORTS: Record<string, string> = { captured: "d.updated_at", name: "r.registered_name", rera: "r.rera_id" };

/** Optional table filters (Admin → RERA capture filter bar). Absent = previous behaviour. */
export type RegistrationFilter = {
  status?: string | null; captured?: "yes" | "no" | null; from?: string | null; to?: string | null;
  sort?: string | null; dir?: "asc" | "desc"; page?: number;
};

export async function searchRegistrations(q: string, f: RegistrationFilter = {}) {
  const t = q.trim();
  const id = normalizeReraId(t);
  const like = `%${t.replace(/[%_\\]/g, "\\$&")}%`;
  const extra = !!(f.status || f.captured || f.from || f.to);
  const where: string[] = [];
  const params: unknown[] = [];
  if (id) {
    where.push("r.rera_id = ?");
    params.push(id);
  } else if (t) {
    where.push("(r.registered_name LIKE ? OR r.promoter_name_raw LIKE ? OR r.rera_id LIKE ? OR r.raw_taluka LIKE ?)");
    params.push(like, like, like, like);
  } else if (!extra) where.push("d.rera_id IS NOT NULL");
  if (f.status && (REGISTRATION_STATUSES as readonly string[]).includes(f.status)) {
    where.push("r.status = ?");
    params.push(f.status);
  }
  if (f.captured === "yes") where.push("d.rera_id IS NOT NULL");
  if (f.captured === "no") where.push("d.rera_id IS NULL");
  if (f.from) {
    where.push("d.updated_at >= ?");
    params.push(`${f.from} 00:00:00`);
  }
  if (f.to) {
    where.push("d.updated_at < DATE_ADD(?, INTERVAL 1 DAY)");
    params.push(f.to);
  }
  const col = f.sort ? REGISTRATION_SORTS[f.sort] : undefined;
  const order = col ? `${col} IS NULL, ${col} ${f.dir === "asc" ? "ASC" : "DESC"}, r.rera_id` : "d.updated_at IS NULL, d.updated_at DESC, r.registered_name";
  const page = Math.max(1, f.page ?? 1);
  return query<{ rera_id: string; registered_name: string; status: string; promoter_name_raw: string | null; raw_taluka: string | null; captured_at: string | null }>(
    `SELECT r.rera_id, r.registered_name, r.status, r.promoter_name_raw, r.raw_taluka, d.updated_at captured_at
       FROM rera_registrations r LEFT JOIN rera_project_details d ON d.rera_id = r.rera_id
      WHERE ${where.length ? where.join(" AND ") : "1=1"} ORDER BY ${order} LIMIT 50 OFFSET ?`,
    [...params, (page - 1) * 50],
  );
}

/** Projects waiting for manual MahaRERA capture (pipeline jobs blocked on maharera_portal). */
export async function manualQueue(limit = 20) {
  return query<{ entity_id: string; status: string; error_code: string | null; registered_name: string | null; created_at: string }>(
    `SELECT j.entity_id, j.status, j.error_code, r.registered_name, j.created_at
       FROM pipeline_jobs j LEFT JOIN rera_registrations r ON r.rera_id = j.entity_id
      WHERE j.source = 'maharera_portal' AND j.status IN ('blocked_auth','manual_queue')
        AND NOT EXISTS (SELECT 1 FROM rera_project_details d WHERE d.rera_id = j.entity_id)
      ORDER BY j.created_at LIMIT ?`,
    [limit],
  );
}

export async function getReraProfile(reraIdRaw: string) {
  const reraId = normalizeReraId(reraIdRaw);
  if (!reraId) return null;
  const [reg] = await query<Registration & { project_name: string | null; project_slug: string | null; location_status: string | null }>(
    `SELECT r.rera_id, r.project_id, r.registered_name, r.developer_id, r.promoter_name_raw, r.project_type, r.project_type_raw, r.status,
            r.original_completion, r.proposed_completion, r.total_units, r.snapshot_as_of, r.raw_district, r.raw_taluka, r.pincode, r.registration_date,
            p.name project_name, p.slug project_slug, p.location_status
       FROM rera_registrations r LEFT JOIN projects p ON p.id = r.project_id WHERE r.rera_id = ?`,
    [reraId],
  );
  if (!reg) return null;
  const like = `${reraId}:%`;
  const [details, buildings, unitTypes, parking, professionals, agents, documents, qpr, conflicts, hist, prov, candidates] = await Promise.all([
    query<Record<string, unknown>>("SELECT * FROM rera_project_details WHERE rera_id = ?", [reraId]),
    query<Record<string, unknown>>("SELECT * FROM rera_buildings WHERE rera_id = ? ORDER BY building_name, wing", [reraId]),
    query<Record<string, unknown>>("SELECT * FROM rera_unit_types WHERE rera_id = ? ORDER BY building_name, carpet_area_sqm, apartment_type", [reraId]),
    query<Record<string, unknown>>("SELECT * FROM rera_parking WHERE rera_id = ? ORDER BY building_name, parking_type", [reraId]),
    query<Record<string, unknown>>("SELECT * FROM rera_professionals WHERE rera_id = ? ORDER BY role, name", [reraId]),
    query<Record<string, unknown>>("SELECT * FROM rera_agents WHERE rera_id = ? ORDER BY agent_name", [reraId]),
    query<{ id: number; doc_category: string; doc_name: string; uploaded_on: string | null; source_url: string | null; stored_path: string | null; sha256: string | null;
      bytes: number | null; page_count: number | null; text_method: string | null; ocr_status: string | null; fetch_status: string; created_at: string; text_len: number | null }>(
      `SELECT id, doc_category, doc_name, uploaded_on, source_url, stored_path, sha256, bytes, page_count, text_method, ocr_status, fetch_status, created_at,
              CHAR_LENGTH(text_extracted) text_len
         FROM rera_documents WHERE rera_id = ? ORDER BY uploaded_on DESC, id DESC`, [reraId],
    ),
    query<{ id: number; quarter: string; construction_pct: string | null; units_booked: number | null; funds_utilised: number | null; source_doc_id: number | null }>(
      "SELECT id, quarter, construction_pct, units_booked, funds_utilised, source_doc_id FROM qpr WHERE rera_id = ? ORDER BY quarter DESC", [reraId],
    ),
    query<{ id: number; entity: string; field: string; value_a: string | null; source_a: string; value_b: string | null; source_b: string; resolution: string | null; created_at: string }>(
      `SELECT id, entity, field, value_a, source_a, value_b, source_b, resolution, created_at FROM conflict_log
        WHERE entity_id = ? OR entity_id LIKE ? ORDER BY id DESC LIMIT 50`, [reraId, like],
    ),
    query<{ id: number; entity: string; entity_id: string; field: string; old_value: string | null; new_value: string | null; source: string | null; changed_at: string; email: string | null }>(
      `SELECT h.id, h.entity, h.entity_id, h.field, h.old_value, h.new_value, h.source, h.changed_at, COALESCE(u.email, u.phone) email
         FROM record_history h LEFT JOIN users u ON u.id = h.changed_by
        WHERE h.entity_id = ? OR h.entity_id LIKE ? ORDER BY h.id DESC LIMIT 50`, [reraId, like],
    ),
    query<{ entity_type: string; entity_id: string; field_name: string; source_name: string | null; source_ref: string | null; retrieved_at: string; confidence_score: string | null; extraction_method: string | null }>(
      `SELECT entity_type, entity_id, field_name, source_name, source_ref, retrieved_at, confidence_score, extraction_method FROM field_provenance
        WHERE is_current = 1 AND entity_type IN ('rera_project_details','rera_buildings','rera_unit_types','rera_parking','rera_professionals','rera_agents','qpr')
          AND (entity_id = ? OR entity_id LIKE ?) ORDER BY id DESC`, [reraId, like],
    ),
    reg.project_id
      ? query<{ id: number; lat: string; lng: string; score: string; status: string; source_ref: string | null }>(
        "SELECT id, lat, lng, score, status, source_ref FROM location_candidates WHERE project_id = ? AND method = 'admin' ORDER BY id DESC", [reg.project_id],
      )
      : Promise.resolve([]),
  ]);
  // Latest source per section (for the "last captured from" line).
  const sectionSource: Record<string, { source_name: string | null; source_ref: string | null; retrieved_at: string; confidence_score: number | null }> = {};
  for (const p of prov) {
    const key = p.entity_type;
    if (!sectionSource[key] || p.retrieved_at > sectionSource[key].retrieved_at) {
      sectionSource[key] = { source_name: p.source_name, source_ref: p.source_ref, retrieved_at: p.retrieved_at, confidence_score: n(p.confidence_score) };
    }
  }
  const d = details[0] ?? null;
  const toNum = (r: Record<string, unknown>, keys: string[]) => ({ ...r, ...Object.fromEntries(keys.map((k) => [k, n(r[k])])) });
  return {
    registration: { ...reg, total_units: n(reg.total_units), project_id: n(reg.project_id) },
    details: d
      ? (toNum(d, ["land_area_sqm", "approved_layout_area_sqm", "permissible_builtup_sqm", "sanctioned_builtup_sqm", "rg_open_space_sqm", "latitude", "longitude", "extension_count", "litigation_declared", "investor_other_than_promoter", "has_financial_encumbrance"]) as Record<string, unknown>)
      : null,
    buildings: buildings.map((r) => toNum(r, ["id", "sanctioned_floors", "habitable_floors", "residential_units", "non_residential_units", "total_units"])),
    unitTypes: unitTypes.map((r) => toNum(r, ["id", "carpet_area_sqm", "carpet_area_sqft", "total_units", "booked_units", "available_units"])),
    parking: parking.map((r) => toNum(r, ["id", "two_wheeler", "four_wheeler", "total", "allotted"])),
    professionals: professionals.map((r) => toNum(r, ["id"])),
    agents: agents.map((r) => toNum(r, ["id"])),
    documents: documents.map((x) => ({ ...x, id: Number(x.id), bytes: n(x.bytes), page_count: n(x.page_count), text_len: n(x.text_len) })),
    qpr: qpr.map((x) => ({ ...x, id: Number(x.id), construction_pct: n(x.construction_pct), units_booked: n(x.units_booked), funds_utilised: n(x.funds_utilised) })),
    conflicts,
    history: hist,
    sectionSource,
    candidates,
  };
}
export type ReraProfile = NonNullable<Awaited<ReturnType<typeof getReraProfile>>>;

/** All issues for the stored profile (shown at the top of the editor). */
export function profileIssues(p: ReraProfile): Issues {
  const d = (p.details ?? {}) as DetailsInput & Record<string, unknown>;
  const details: DetailsInput = {
    latitude: d.latitude as number | null, longitude: d.longitude as number | null,
    original_completion: (d.original_completion as string | null) ?? null, revised_completion: (d.revised_completion as string | null) ?? null,
  };
  const all = merge(
    p.details ? validateDetails(details) : { errors: [], warnings: [] },
    validateBuildings(p.buildings as unknown as BuildingInput[]),
    validateUnitTypes(p.unitTypes as unknown as UnitTypeInput[], p.registration.project_type),
    validateParking(p.parking as unknown as ParkingInput[]),
  );
  all.warnings.push(...crossCheck(p.buildings as unknown as BuildingInput[], p.unitTypes as unknown as UnitTypeInput[], p.registration.total_units));
  return all;
}
