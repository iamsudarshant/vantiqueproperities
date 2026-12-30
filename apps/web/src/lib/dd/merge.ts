import "server-only";
import type { PoolConnection, ResultSetHeader, RowDataPacket } from "@/lib/pg-compat";
import { pool } from "../db";
import { getPath, type Capture } from "./extract";
import type { Consolidated } from "./consolidate-core";
import { ADMIN_EDIT_SOURCE_TYPE, adminHoldsField, adminHoldsSection, docCategory, forumForCourt, heldSet, mergeKeepsExisting } from "./merge-pure";

export { docCategory, forumForCourt };
import { MAHARERA_ASSESSMENT_LABEL, MAHARERA_ASSESSMENT_SHORT } from "./source-label";
import { cleanText, distanceM, nameKey, normalizeIfsc, parseNumber, sameName, CIN_RE, LLPIN_RE } from "./normalize";
import { hasSitePinSql, isAreaPin } from "../area-pin";

/**
 * Stage 8 (application update): consolidated L1 values → L3 (rera_project_details, rera_buildings, rera_unit_types,
 * rera_parking, rera_promoter_persons / directors / promoter_directors, rera_documents, rera_encumbrances, litigation
 * for complaints / appeals / declared cases) + location candidates.
 *
 * Rules (docs/DUE_DILIGENCE_SPEC.md §2, §6):
 *  - Only values whose extracted_fields status is 'unverified' or 'verified' are used; manual_review / conflict /
 *    rejected values (unreadable, inferred, sanity-flagged, differing between captures) never reach L3.
 *  - Never downgrade: a different current value whose provenance confidence is ≥ ours is kept and the disagreement is
 *    logged to conflict_log (resolution NULL - conflicts are never auto-resolved). A strictly lower-confidence value is
 *    replaced, with record_history and an unresolved conflict_log row keeping both values.
 *  - Row sections already held from another source are never replaced; a differing set is logged as a conflict.
 *  - Admin edits win (owner request 2026-11-18): a field, row section, person list or legal list an editor changed in
 *    Admin → Projects → [id] (field_provenance.source_type 'admin_edit') is never overwritten, re-added or re-inserted;
 *    the skip is listed in the report ("admin edit kept").
 *  - Every write: field_provenance (source_type 'project_file', source_file_id, source_tile, extraction_method
 *    'image_vision'), record_history for changed values, and one audit_log row.
 *  - Unknown registration numbers → dd_new_project_candidates (never auto-created).
 *  - Coordinates → location_candidates (method 'maharera_screenshot', score 0.9) only when valid, inside MMR, not shared
 *    with another registration and within 2 km of the village / locality / pincode centroid when one is known;
 *    otherwise a research_findings 'location_check' row is added for location research.
 *  - dryRun: everything runs inside a transaction that is rolled back; the returned report is the diff.
 */

export const PROJECT_FILE_SOURCE = "project_file";
export const SCREENSHOT_SOURCE = "maharera_screenshot";
export const LOCATION_RADIUS_M = 2000;
export const CANDIDATE_SCORE_PASS = 0.9;
export const CANDIDATE_SCORE_NO_CENTROID = 0.75;

export type FieldState = { status: string; confidence: number };
export type Change = { table: string; entityId: string; field: string; before: unknown; after: unknown; op: "insert" | "update" | "provenance" };
export type MergeReport = {
  registrationNo: string; dryRun: boolean; projectId: number | null; newProjectCandidate: boolean;
  changes: Change[]; unchanged: number; skipped: { field: string; reason: string }[]; conflicts: { field: string; ours: unknown; theirs: unknown; source: string }[];
  location: { action: "candidate" | "exists" | "flagged" | "none"; reason: string; distanceM?: number | null };
};

const PROV_CONF: Record<string, number> = { verified: 0.9, indicative: 0.6, estimated: 0.4, unavailable: 0 };
const str = (v: unknown) => (v == null ? null : typeof v === "object" ? JSON.stringify(v) : String(v));
const same = (a: unknown, b: unknown) => {
  if (a == null || b == null) return a == null && b == null;
  const na = Number(a), nb = Number(b);
  if (typeof a !== "boolean" && String(a).trim() !== "" && Number.isFinite(na) && Number.isFinite(nb)) return Math.abs(na - nb) < 1e-6;
  return String(a).trim().toUpperCase() === String(b).trim().toUpperCase();
};

type Ctx = {
  conn: PoolConnection; reraId: string; userId: number | null; projectFileSourceId: number; report: MergeReport; cons: Consolidated;
  states: Map<string, FieldState>;
  /** Current admin-edit provenance keys for this registration (see merge-pure adminHolds*). */
  held: ReadonlySet<string>;
};

const ADMIN_KEPT = "admin edit kept";

async function loadHeld(conn: PoolConnection, reraId: string, developerId: number | null): Promise<Set<string>> {
  const [rows] = await conn.query<RowDataPacket[]>(
    `SELECT entity_type, entity_id, field_name FROM field_provenance
      WHERE is_current = 1 AND source_type = ? AND (entity_id = ? OR entity_id LIKE ?${developerId ? " OR (entity_type = 'developers' AND entity_id = ?)" : ""})`,
    developerId ? [ADMIN_EDIT_SOURCE_TYPE, reraId, `${reraId}:%`, String(developerId)] : [ADMIN_EDIT_SOURCE_TYPE, reraId, `${reraId}:%`],
  );
  return heldSet(rows as { entity_type: string; entity_id: string; field_name: string }[]);
}

/* ------------------------------------------------------------------ field eligibility */

/** extracted_fields status per (file, path) for the captures, verifier rows taking precedence. */
async function loadStates(conn: PoolConnection, fileIds: number[]): Promise<Map<string, FieldState>> {
  const m = new Map<string, FieldState>();
  if (!fileIds.length) return m;
  const [rows] = await conn.query<RowDataPacket[]>(
    `SELECT ef.file_id, ef.field_path, ef.verification_status, ef.confidence, e.engine
       FROM extracted_fields ef JOIN file_extractions e ON e.id = ef.extraction_id
      WHERE ef.file_id IN (?) ORDER BY (e.engine = 'claude-verifier') ASC, e.id ASC`,
    [fileIds],
  );
  for (const r of rows) m.set(`${r.file_id}|${r.field_path}`, { status: r.verification_status, confidence: Number(r.confidence) });
  return m;
}

function sourceOf(ctx: Ctx, path: string): { fileId: number; file: string; tile: number | null } {
  const sec = path.split(/[.[]/)[0];
  const s = ctx.cons.sectionSource[sec];
  return s ?? { fileId: ctx.cons.captures[0].fileId, file: ctx.cons.captures[0].file, tile: null };
}

const conflictPaths = (ctx: Ctx) => new Set(ctx.cons.conflicts.map((c) => c.field));

/** A leaf may reach L3: legible, not under review, not conflicting between captures. Returns its confidence. */
function eligible(ctx: Ctx, path: string): { ok: boolean; confidence: number; reason?: string } {
  if (conflictPaths(ctx).has(path)) return { ok: false, confidence: 0, reason: "differs between captures" };
  const src = sourceOf(ctx, path);
  const st = ctx.states.get(`${src.fileId}|${path}`);
  if (!st) return { ok: true, confidence: 0.85 };
  if (st.status === "verified") return { ok: true, confidence: Math.max(st.confidence, 0.95) };
  if (st.status === "unverified") return { ok: true, confidence: st.confidence };
  return { ok: false, confidence: st.confidence, reason: st.status };
}

/** All leaves under a row prefix eligible? */
function rowEligible(ctx: Ctx, prefix: string): { ok: boolean; reason?: string } {
  const src = sourceOf(ctx, prefix);
  for (const [k, st] of ctx.states) {
    const [fid, p] = [Number(k.slice(0, k.indexOf("|"))), k.slice(k.indexOf("|") + 1)];
    if (fid !== src.fileId || !(p === prefix || p.startsWith(`${prefix}.`))) continue;
    if (st.status === "manual_review" || st.status === "conflict") return { ok: false, reason: st.status };
  }
  for (const c of conflictPaths(ctx)) if (c.startsWith(`${prefix}.`)) return { ok: false, reason: "differs between captures" };
  return { ok: true };
}

/* ------------------------------------------------------------------ write plumbing */

async function audit(ctx: Ctx, action: string, entityType: string, entityId: string, diff: unknown) {
  await ctx.conn.query("INSERT INTO audit_log (actor_id, action, entity_type, entity_id, diff_json) VALUES (?, ?, ?, ?, ?)", [
    ctx.userId, action, entityType, entityId.slice(0, 64), JSON.stringify(diff),
  ]);
}

async function history(ctx: Ctx, entity: string, entityId: string, field: string, oldV: unknown, newV: unknown, source: string) {
  await ctx.conn.query("INSERT INTO record_history (entity, entity_id, field, old_value, new_value, source, changed_by) VALUES (?, ?, ?, ?, ?, ?, ?)", [
    entity, entityId.slice(0, 64), field.slice(0, 64), str(oldV)?.slice(0, 2000) ?? null, str(newV)?.slice(0, 2000) ?? null, source.slice(0, 200), ctx.userId,
  ]);
}

type Prov = { id: number; source_id: number; source_type: string | null; source_file_id: number | null; confidence: number };
async function currentProv(ctx: Ctx, entityType: string, entityId: string, field: string): Promise<Prov | null> {
  const [[p]] = await ctx.conn.query<RowDataPacket[]>(
    `SELECT id, source_id, source_type, source_file_id, confidence, confidence_score FROM field_provenance
      WHERE entity_type = ? AND entity_id = ? AND field_name = ? AND is_current = 1 ORDER BY id DESC LIMIT 1`, [entityType, entityId, field],
  );
  if (!p) return null;
  return {
    id: Number(p.id), source_id: Number(p.source_id), source_type: p.source_type, source_file_id: p.source_file_id == null ? null : Number(p.source_file_id),
    confidence: p.confidence_score != null ? Number(p.confidence_score) : PROV_CONF[p.confidence] ?? 0.5,
  };
}

async function writeProv(ctx: Ctx, entityType: string, entityId: string, field: string, value: unknown, src: { fileId: number; file: string; tile: number | null }, confidence: number) {
  const [res] = await ctx.conn.query<ResultSetHeader>(
    `INSERT INTO field_provenance (entity_type, entity_id, field_name, value_json, source_id, source_name, source_type, source_file_id, source_tile, source_ref,
                                   retrieved_at, confidence, confidence_score, extraction_method)
     VALUES (?, ?, ?, ?, ?, ?, 'project_file', ?, ?, ?, UTC_TIMESTAMP(), ?, ?, 'image_vision')`,
    [entityType, entityId.slice(0, 64), field.slice(0, 64), JSON.stringify(value ?? null), ctx.projectFileSourceId, MAHARERA_ASSESSMENT_SHORT,
      src.fileId, src.tile == null ? null : String(src.tile), srcLabel(src).slice(0, 1000),
      confidence >= 0.9 ? "verified" : "indicative", Math.round(confidence * 100) / 100],
  );
  await ctx.conn.query(
    "UPDATE field_provenance SET is_current = 0, superseded_by = ? WHERE entity_type = ? AND entity_id = ? AND field_name = ? AND is_current = 1 AND id <> ?",
    [res.insertId, entityType, entityId.slice(0, 64), field.slice(0, 64), res.insertId],
  );
}

async function logConflict(ctx: Ctx, entity: string, entityId: string, field: string, ours: unknown, theirs: unknown, theirSource: string, ourSource: string) {
  const a = str(ours)?.slice(0, 1000) ?? null, b = str(theirs)?.slice(0, 1000) ?? null;
  ctx.report.conflicts.push({ field: `${entity}.${field}`, ours, theirs, source: theirSource });
  const [[dup]] = await ctx.conn.query<RowDataPacket[]>(
    "SELECT id FROM conflict_log WHERE entity = ? AND entity_id = ? AND field = ? AND value_a <=> ? AND value_b <=> ? LIMIT 1", [entity, entityId.slice(0, 64), field.slice(0, 64), a, b],
  );
  if (dup) return;
  await ctx.conn.query("INSERT INTO conflict_log (entity, entity_id, field, value_a, source_a, value_b, source_b) VALUES (?, ?, ?, ?, ?, ?, ?)", [
    entity, entityId.slice(0, 64), field.slice(0, 64), a, ourSource.slice(0, 200), b, theirSource.slice(0, 200),
  ]);
}

/** User-facing source text. File names / tiles are never shown (owner decision 2026-11-18); source_file_id keeps the audit link. */
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- signature kept for call sites; arg intentionally ignored
const srcLabel = (_s: { fileId: number; file: string; tile: number | null }) => MAHARERA_ASSESSMENT_LABEL;

/* ------------------------------------------------------------------ project details */

type DetailMap = { col: string; path: string; value: (c: Capture, p: Record<string, unknown>) => unknown };

const DETAIL_MAP: DetailMap[] = [
  { col: "planning_authority", path: "basic.planningAuthority", value: (c) => c.basic.planningAuthority },
  { col: "planning_authority_full_name", path: "basic.planningAuthorityFullName", value: (c) => c.basic.planningAuthorityFullName },
  { col: "project_status_text", path: "basic.projectStatus", value: (c) => c.basic.status },
  { col: "original_completion", path: "basic.originalCompletion", value: (c) => c.basic.originalCompletion },
  { col: "revised_completion", path: "basic.revisedCompletion", value: (c) => c.basic.revisedCompletion },
  { col: "cts_survey_no", path: "land.ctsSurveyNo", value: (c) => c.land.ctsSurveyNo },
  { col: "land_area_sqm", path: "land.projectLandAreaSqm", value: (c) => c.land.projectLandAreaSqm },
  { col: "approved_layout_area_sqm", path: "land.approvedLayoutAreaSqm", value: (c) => c.land.approvedLayoutAreaSqm },
  { col: "permissible_builtup_sqm", path: "land.permissibleBuiltupSqm", value: (c) => c.land.permissibleBuiltupSqm },
  { col: "sanctioned_builtup_sqm", path: "land.sanctionedBuiltupSqm", value: (c) => c.land.sanctionedBuiltupSqm },
  { col: "rg_open_space_sqm", path: "land.rgOpenSpaceSqm", value: (c) => c.land.rgOpenSpaceSqm },
  { col: "address_line", path: "address.address", value: (c) => c.address.address },
  { col: "street", path: "address.street", value: (c) => c.address.street },
  { col: "locality", path: "address.locality", value: (c) => c.address.locality },
  { col: "village", path: "address.village", value: (c) => c.address.village },
  { col: "taluka", path: "address.taluka", value: (c) => c.address.taluka },
  { col: "district", path: "address.district", value: (c) => c.address.district },
  { col: "pincode", path: "address.pincode", value: (c) => (c.address.pincode && /^\d{6}$/.test(c.address.pincode) ? c.address.pincode : null) },
  { col: "boundary_east", path: "address.boundaryEast", value: (c) => c.address.boundaries.east },
  { col: "boundary_west", path: "address.boundaryWest", value: (c) => c.address.boundaries.west },
  { col: "boundary_north", path: "address.boundaryNorth", value: (c) => c.address.boundaries.north },
  { col: "boundary_south", path: "address.boundarySouth", value: (c) => c.address.boundaries.south },
  { col: "promoter_type_text", path: "promoter.type", value: (c) => c.promoter.type },
  { col: "promoter_gstin", path: "promoter.gstinNumber", value: (c) => (c.promoter.gstin && /^\d{2}[A-Z]{5}\d{4}[A-Z][0-9A-Z]Z[0-9A-Z]$/.test(c.promoter.gstin) ? c.promoter.gstin : null) },
  { col: "litigation_declared", path: "litigation.answer", value: (c) => c.litigation.declared },
  { col: "investor_other_than_promoter", path: "investorOtherThanPromoter.answer", value: (c) => c.investorOtherThanPromoter },
  { col: "has_financial_encumbrance", path: "financialEncumbrance.answer", value: (c) => c.encumbrance.declared },
  { col: "bank_name", path: "bank.name", value: (c) => c.bank.name },
  { col: "bank_ifsc", path: "bank.ifsc", value: (c) => (c.bank.ifsc && normalizeIfsc(c.bank.ifsc).valid ? c.bank.ifsc : null) },
  { col: "conveyance_legal_entity", path: "conveyance.legalEntity", value: (c) => c.conveyance.legalEntity },
  { col: "conveyance_legal_society", path: "conveyance.legalSociety", value: (c) => c.conveyance.legalSociety },
  { col: "landowner_types", path: "landowners.typesChecked", value: (c) => (c.landowners.typesChecked.length ? c.landowners.typesChecked.join(", ").slice(0, 300) : null) },
];

const BOOL_COLS = new Set(["litigation_declared", "investor_other_than_promoter", "has_financial_encumbrance"]);

async function mergeDetails(ctx: Ctx) {
  const c = ctx.cons.capture;
  const [[cur]] = await ctx.conn.query<RowDataPacket[]>("SELECT * FROM rera_project_details WHERE rera_id = ? FOR UPDATE", [ctx.reraId]);
  const sets: Record<string, unknown> = {};
  const provs: { col: string; value: unknown; conf: number; src: ReturnType<typeof sourceOf> }[] = [];
  for (const m of DETAIL_MAP) {
    let v = m.value(c, ctx.cons.payload);
    if (v == null) continue;
    if (adminHoldsField(ctx.held, "rera_project_details", ctx.reraId, m.col)) {
      ctx.report.skipped.push({ field: `rera_project_details.${m.col}`, reason: ADMIN_KEPT });
      continue;
    }
    // Row / array leaves (typesChecked) are checked on their first element.
    const leafPath = m.path === "landowners.typesChecked" ? "landowners.typesChecked[0]" : m.path;
    const el = eligible(ctx, leafPath);
    if (!el.ok) {
      ctx.report.skipped.push({ field: `rera_project_details.${m.col}`, reason: el.reason ?? "not eligible" });
      continue;
    }
    if (BOOL_COLS.has(m.col)) v = v ? 1 : 0;
    const src = sourceOf(ctx, m.path);
    const old = cur ? cur[m.col] : null;
    const oldN = BOOL_COLS.has(m.col) && old != null ? Number(old) : old;
    if (same(oldN, v)) {
      const prov = await currentProv(ctx, "rera_project_details", ctx.reraId, m.col);
      if (!prov || (prov.source_type === PROVENANCE_TYPE && prov.confidence < el.confidence)) provs.push({ col: m.col, value: v, conf: el.confidence, src });
      ctx.report.unchanged++;
      continue;
    }
    if (oldN != null) {
      const prov = await currentProv(ctx, "rera_project_details", ctx.reraId, m.col);
      const theirConf = prov?.confidence ?? 0.5;
      const theirSrc = prov ? `${prov.source_type ?? "source"} #${prov.source_file_id ?? prov.source_id}` : "existing value (no provenance)";
      const ownEarlier = prov?.source_type === PROVENANCE_TYPE;
      if (mergeKeepsExisting(prov ? { sourceType: prov.source_type, confidence: theirConf } : null, el.confidence)) {
        await logConflict(ctx, "rera_project_details", ctx.reraId, m.col, v, oldN, theirSrc, srcLabel(src));
        ctx.report.skipped.push({ field: `rera_project_details.${m.col}`, reason: `kept existing value (confidence ${theirConf} ≥ ${el.confidence})` });
        continue;
      }
      if (!ownEarlier) await logConflict(ctx, "rera_project_details", ctx.reraId, m.col, v, oldN, theirSrc, srcLabel(src));
    }
    sets[m.col] = v;
    provs.push({ col: m.col, value: v, conf: el.confidence, src });
    ctx.report.changes.push({ table: "rera_project_details", entityId: ctx.reraId, field: m.col, before: oldN ?? null, after: v, op: cur ? "update" : "insert" });
  }
  // Revised completion before original would violate chk_rpd_completion: keep both out and flag.
  const orig = (sets.original_completion ?? cur?.original_completion) as string | null | undefined;
  const rev = (sets.revised_completion ?? cur?.revised_completion) as string | null | undefined;
  if (orig && rev && String(rev).slice(0, 10) < String(orig).slice(0, 10)) {
    delete sets.revised_completion;
    ctx.report.skipped.push({ field: "rera_project_details.revised_completion", reason: "revised completion earlier than original" });
  }
  // Coordinates: only valid, unshared page coordinates are stored as the page value (the map pin goes through Location review).
  const co = c.address.coords;
  if (co.ok && !ctx.cons.sharedCoordinate && eligible(ctx, "address.latitude").ok && eligible(ctx, "address.longitude").ok
    && co.lat >= 15.5 && co.lat <= 22.1 && co.lng >= 72.5 && co.lng <= 80.95) {
    for (const [col, v] of [["latitude", Math.round(co.lat * 1e7) / 1e7], ["longitude", Math.round(co.lng * 1e7) / 1e7]] as const) {
      if (adminHoldsField(ctx.held, "rera_project_details", ctx.reraId, "latitude") || adminHoldsField(ctx.held, "rera_project_details", ctx.reraId, "longitude")) {
        ctx.report.skipped.push({ field: `rera_project_details.${col}`, reason: ADMIN_KEPT });
        continue;
      }
      if (!same(cur?.[col], v) && cur?.[col] == null) {
        sets[col] = v;
        provs.push({ col, value: v, conf: 0.85, src: sourceOf(ctx, "address.latitude") });
        ctx.report.changes.push({ table: "rera_project_details", entityId: ctx.reraId, field: col, before: null, after: v, op: cur ? "update" : "insert" });
      }
    }
  }
  const cols = Object.keys(sets);
  if (cols.length) {
    if (!cur) await ctx.conn.query("INSERT INTO rera_project_details (rera_id) VALUES (?)", [ctx.reraId]);
    await ctx.conn.query(`UPDATE rera_project_details SET ${cols.map((k) => `\`${k}\` = ?`).join(", ")} WHERE rera_id = ?`, [...cols.map((k) => sets[k]), ctx.reraId]);
    for (const k of cols) await history(ctx, "rera_project_details", ctx.reraId, k, cur?.[k] ?? null, sets[k], "project_file");
    await audit(ctx, "dd.merge.details", "rera_registration", ctx.reraId, { changes: cols.map((k) => ({ field: k, before: cur?.[k] ?? null, after: sets[k] })) });
  }
  for (const p of provs) if (cols.includes(p.col) || same(cur?.[p.col] != null && BOOL_COLS.has(p.col) ? Number(cur[p.col]) : cur?.[p.col], p.value)) await writeProv(ctx, "rera_project_details", ctx.reraId, p.col, p.value, p.src, p.conf);
}

const PROVENANCE_TYPE = "project_file";

/* ------------------------------------------------------------------ row sections */

type RowSpec = { table: string; key: string[]; cols: string[] };

async function syncRows(ctx: Ctx, spec: RowSpec, rows: { values: Record<string, unknown>; path: string }[], section: string) {
  if (!rows.length) return;
  if (adminHoldsSection(ctx.held, spec.table, ctx.reraId)) {
    ctx.report.skipped.push({ field: spec.table, reason: ADMIN_KEPT });
    return;
  }
  const [existing] = await ctx.conn.query<RowDataPacket[]>(`SELECT id, ${spec.cols.map((c) => `\`${c}\``).join(", ")} FROM ${spec.table} WHERE rera_id = ? ORDER BY id`, [ctx.reraId]);
  // Numbers compare as numbers (DECIMAL "20.90" = 20.9); text case-insensitively.
  const part = (v: unknown) => (v == null ? "" : typeof v === "number" || (typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v.trim())) ? String(Number(v)) : String(v).trim().toUpperCase());
  const keyOf = (r: Record<string, unknown>) => spec.key.map((k) => part(r[k])).join("|");
  // Repeated keys (e.g. two wings printed under one building name) are matched by occurrence: key#1, key#2 …
  const occ = (list: Record<string, unknown>[]) => {
    const seen = new Map<string, number>();
    return list.map((r) => {
      const k = keyOf(r);
      const n = (seen.get(k) ?? 0) + 1;
      seen.set(k, n);
      return `${k}#${n}`;
    });
  };
  // Who owns the existing rows?
  let foreign = false;
  for (const e of existing) {
    const prov = await currentProv(ctx, spec.table, `${ctx.reraId}:${e.id}`, "_row");
    if (!prov || prov.source_type !== PROVENANCE_TYPE) {
      foreign = true;
      break;
    }
  }
  const src = sourceOf(ctx, section);
  if (foreign && existing.length) {
    const theirs = new Set(existing.map((e) => keyOf(e)));
    const ours = new Set(rows.map((r) => keyOf(r.values)));
    const equal = theirs.size === ours.size && [...ours].every((k) => theirs.has(k));
    if (!equal) {
      await logConflict(ctx, spec.table, ctx.reraId, "_rows", [...ours].sort().join("; "), [...theirs].sort().join("; "), "existing rows (other source)", srcLabel(src));
      ctx.report.skipped.push({ field: spec.table, reason: "rows held from another source differ; logged as conflict" });
    } else ctx.report.unchanged += rows.length;
    return;
  }
  const existingKeys = occ(existing);
  const byKey = new Map(existing.map((e, i) => [existingKeys[i], e]));
  const rowKeys = occ(rows.map((r) => r.values));
  for (const [ri, r] of rows.entries()) {
    const hit = byKey.get(rowKeys[ri]);
    if (hit) {
      const diff = spec.cols.filter((c) => !same(hit[c], r.values[c]) && r.values[c] != null);
      if (!diff.length) {
        ctx.report.unchanged++;
        continue;
      }
      await ctx.conn.query(`UPDATE ${spec.table} SET ${diff.map((c) => `\`${c}\` = ?`).join(", ")} WHERE id = ?`, [...diff.map((c) => r.values[c]), hit.id]);
      for (const c of diff) {
        await history(ctx, spec.table, `${ctx.reraId}:${hit.id}`, c, hit[c], r.values[c], "project_file");
        ctx.report.changes.push({ table: spec.table, entityId: `${ctx.reraId}:${hit.id}`, field: c, before: hit[c], after: r.values[c], op: "update" });
      }
      await writeProv(ctx, spec.table, `${ctx.reraId}:${hit.id}`, "_row", r.values, { ...src, tile: src.tile }, 0.85);
      await audit(ctx, `dd.merge.${spec.table}`, "rera_registration", ctx.reraId, { op: "update", id: hit.id, diff: Object.fromEntries(diff.map((c) => [c, [hit[c], r.values[c]]])) });
    } else {
      const [ins] = await ctx.conn.query<ResultSetHeader>(
        `INSERT INTO ${spec.table} (rera_id, ${spec.cols.map((c) => `\`${c}\``).join(", ")}) VALUES (?, ${spec.cols.map(() => "?").join(", ")})`,
        [ctx.reraId, ...spec.cols.map((c) => r.values[c] ?? null)],
      );
      ctx.report.changes.push({ table: spec.table, entityId: `${ctx.reraId}:${ins.insertId}`, field: "_row", before: null, after: r.values, op: "insert" });
      await writeProv(ctx, spec.table, `${ctx.reraId}:${ins.insertId}`, "_row", r.values, src, 0.85);
      await audit(ctx, `dd.merge.${spec.table}`, "rera_registration", ctx.reraId, { op: "insert", id: ins.insertId, row: r.values });
    }
  }
}

const wingOf = (w: string | null) => (w && !/^(na|n\/a|-)$/i.test(w) ? w.slice(0, 60) : null);

async function mergeRows(ctx: Ctx) {
  const c = ctx.cons.capture;
  const p = ctx.cons.payload;
  // Units in floor-type layout attach residential / non-residential / total to their building.
  const floorTotals = new Map<string, { r: number | null; n: number | null; t: number | null }>();
  if (c.units.format === "floor") for (const u of c.units.rows) if (u.building) floorTotals.set(`${u.building}|${wingOf(u.wing) ?? ""}`.toUpperCase(), { r: u.residential, n: u.nonResidential, t: u.total });

  const bRaw = Array.isArray(getPath(p, "buildings.rows")) ? (getPath(p, "buildings.rows") as unknown[]) : [];
  const buildings: { values: Record<string, unknown>; path: string }[] = [];
  bRaw.forEach((_, i) => {
    const path = `buildings.rows[${i}]`;
    const el = rowEligible(ctx, path);
    const name = cleanText(getPath(p, `${path}.name`) ?? getPath(p, `${path}.buildingName`));
    if (!el.ok || !name) {
      if (name) ctx.report.skipped.push({ field: path, reason: el.reason ?? "not eligible" });
      return;
    }
    const b = c.buildings.rows.find((x) => x.name === name && (x.wing ?? null) === (cleanText(getPath(p, `${path}.wing`)) ?? null));
    if (!b) return;
    const ft = floorTotals.get(`${name}|${wingOf(b.wing) ?? ""}`.toUpperCase()) ?? (c.buildings.rows.length === 1 && c.units.format === "floor" && c.units.rows.length === 0 && c.units.totals.total != null
      ? { r: c.units.totals.residential, n: c.units.totals.nonResidential, t: c.units.totals.total } : undefined);
    buildings.push({
      path, values: {
        building_name: name.slice(0, 200), wing: wingOf(b.wing), sanctioned_floors: b.sanctionedFloors, habitable_floors: b.habitableFloors,
        residential_units: ft?.r ?? null, non_residential_units: ft?.n ?? null, total_units: ft?.t ?? b.sanctionedApartments ?? null,
        cc_issued_upto: b.ccIssuedUpto?.slice(0, 120) ?? null,
      },
    });
  });
  await syncRows(ctx, { table: "rera_buildings", key: ["building_name", "wing"], cols: ["building_name", "wing", "sanctioned_floors", "habitable_floors", "residential_units", "non_residential_units", "total_units", "cc_issued_upto"] }, buildings, "buildings");

  if (c.units.format === "types") {
    const uRaw = Array.isArray(getPath(p, "units.rows")) ? (getPath(p, "units.rows") as unknown[]) : [];
    const units: { values: Record<string, unknown>; path: string }[] = [];
    uRaw.forEach((_, i) => {
      const path = `units.rows[${i}]`;
      const el = rowEligible(ctx, path);
      const apt = cleanText(getPath(p, `${path}.apartmentType`));
      const count = parseNumber(getPath(p, `${path}.count`));
      const carpet = parseNumber(getPath(p, `${path}.carpetAreaSqm`));
      if (!el.ok || !apt) {
        if (apt) ctx.report.skipped.push({ field: path, reason: el.reason ?? "not eligible" });
        return;
      }
      units.push({ path, values: { building_name: cleanText(getPath(p, `${path}.building`))?.slice(0, 200) ?? null, apartment_type: apt.slice(0, 80), carpet_area_sqm: carpet, total_units: count != null && Number.isInteger(count) ? count : null } });
    });
    await syncRows(ctx, { table: "rera_unit_types", key: ["building_name", "apartment_type", "carpet_area_sqm"], cols: ["building_name", "apartment_type", "carpet_area_sqm", "total_units"] }, units, "units");
  }

  const parking: { values: Record<string, unknown>; path: string }[] = [];
  const pb = Array.isArray(getPath(p, "parking.buildings")) ? (getPath(p, "parking.buildings") as unknown[]) : [];
  pb.forEach((_, bi) => {
    const rows = getPath(p, `parking.buildings[${bi}].rows`);
    if (!Array.isArray(rows)) return;
    const building = cleanText(getPath(p, `parking.buildings[${bi}].building`));
    rows.forEach((_r, ri) => {
      const path = `parking.buildings[${bi}].rows[${ri}]`;
      const el = rowEligible(ctx, path);
      const type = cleanText(getPath(p, `${path}.type`));
      if (!el.ok || !type) {
        if (type) ctx.report.skipped.push({ field: path, reason: el.reason ?? "not eligible" });
        return;
      }
      const n = (k: string) => {
        const v = parseNumber(getPath(p, `${path}.${k}`));
        return v != null && Number.isInteger(v) ? v : null;
      };
      const a2 = n("allotted2w"), a4 = n("allotted4w");
      parking.push({ path, values: { building_name: building?.slice(0, 200) ?? null, parking_type: type.slice(0, 120), two_wheeler: n("twoWheeler"), four_wheeler: n("fourWheeler"), total: n("total"), allotted: a2 == null && a4 == null ? null : (a2 ?? 0) + (a4 ?? 0) } });
    });
  });
  await syncRows(ctx, { table: "rera_parking", key: ["building_name", "parking_type"], cols: ["building_name", "parking_type", "two_wheeler", "four_wheeler", "total", "allotted"] }, parking, "parking");

  // Encumbrance rows.
  if (c.encumbrance.rows.length && eligible(ctx, "financialEncumbrance.answer").ok) {
    const rows = c.encumbrance.rows.map((r, i) => ({
      path: `financialEncumbrance.rows[${i}]`,
      values: { asset_details: r.assetDetails?.slice(0, 400) ?? null, lender: r.lender?.slice(0, 300) ?? null, charge_holder: r.chargeHolder?.slice(0, 300) ?? null, secured_amount: r.securedAmount != null && Number.isInteger(r.securedAmount) ? r.securedAmount : null, secured_amount_raw: r.securedAmountRaw?.slice(0, 60) ?? null, available_in_cersai: r.availableInCersai == null ? null : r.availableInCersai ? 1 : 0, source_file_id: sourceOf(ctx, "financialEncumbrance").fileId },
    })).filter((r) => rowEligible(ctx, r.path).ok);
    await syncRows(ctx, { table: "rera_encumbrances", key: ["lender", "asset_details"], cols: ["asset_details", "lender", "charge_holder", "secured_amount", "secured_amount_raw", "available_in_cersai", "source_file_id"] }, rows, "financialEncumbrance");
  }
}

/* ------------------------------------------------------------------ promoter & persons */

async function mergePromoter(ctx: Ctx, developerId: number | null) {
  const c = ctx.cons.capture;
  const src = sourceOf(ctx, "promoter");
  if (developerId && c.promoter.name && eligible(ctx, "promoter.name").ok) {
    const [[d]] = await ctx.conn.query<RowDataPacket[]>("SELECT legal_name, cin_or_llpin FROM developers WHERE id = ?", [developerId]);
    if (d && !sameName(d.legal_name, c.promoter.name) && nameKey(d.legal_name) !== nameKey(c.promoter.name)) {
      await logConflict(ctx, "rera_registration", ctx.reraId, "promoter", c.promoter.name, d.legal_name, "developers (registry import)", srcLabel(src));
    } else if (d && !d.cin_or_llpin && !adminHoldsField(ctx.held, "developers", String(developerId), "cin_or_llpin")) {
      // CIN / LLPIN printed on the page → promoter linking (only when the name matches and no other promoter holds it).
      const id = [c.promoter.cin, c.promoter.llpin].find((x) => x && (CIN_RE.test(x) || LLPIN_RE.test(x)));
      const path = id === c.promoter.cin ? "promoter.cinNumber" : "promoter.llpinNumber";
      if (id && eligible(ctx, path).ok) {
        const [[other]] = await ctx.conn.query<RowDataPacket[]>("SELECT id FROM developers WHERE cin_or_llpin = ? AND id <> ?", [id, developerId]);
        if (other) await logConflict(ctx, "developers", String(developerId), "cin_or_llpin", id, `held by developer #${other.id}`, "developers", srcLabel(src));
        else {
          await ctx.conn.query("UPDATE developers SET cin_or_llpin = ? WHERE id = ? AND cin_or_llpin IS NULL", [id, developerId]);
          await history(ctx, "developers", String(developerId), "cin_or_llpin", null, id, "project_file");
          await writeProv(ctx, "developers", String(developerId), "cin_or_llpin", id, src, eligible(ctx, path).confidence);
          ctx.report.changes.push({ table: "developers", entityId: String(developerId), field: "cin_or_llpin", before: null, after: id, op: "update" });
          await audit(ctx, "dd.merge.developer_identifier", "developer", String(developerId), { cin_or_llpin: id, reraId: ctx.reraId });
        }
      }
    }
  }
  // Directors / partners / members.
  const seen = new Set<string>();
  const persons = c.persons.filter((x, i) => {
    const k = `${nameKey(x.name)}|${(x.designation ?? "").toUpperCase()}`;
    if (seen.has(k) || !rowEligible(ctx, `directors.rows[${i}]`).ok) return false;
    seen.add(k);
    return true;
  });
  if (!persons.length) return;
  if (adminHoldsSection(ctx.held, "rera_promoter_persons", ctx.reraId)) {
    ctx.report.skipped.push({ field: "rera_promoter_persons", reason: ADMIN_KEPT });
    return;
  }
  const [existing] = await ctx.conn.query<RowDataPacket[]>("SELECT name, designation FROM rera_promoter_persons WHERE rera_id = ?", [ctx.reraId]);
  const have = new Set(existing.map((e) => `${nameKey(e.name)}|${String(e.designation ?? "").toUpperCase()}`));
  for (const x of persons) {
    const k = `${nameKey(x.name)}|${(x.designation ?? "").toUpperCase()}`;
    if (have.has(k)) {
      ctx.report.unchanged++;
      continue;
    }
    const [ins] = await ctx.conn.query<ResultSetHeader>(
      "INSERT IGNORE INTO rera_promoter_persons (rera_id, developer_id, name, designation, din, source_file_id) VALUES (?, ?, ?, ?, ?, ?)",
      [ctx.reraId, developerId, x.name.slice(0, 300), x.designation?.slice(0, 120) ?? null, x.din && /^\d{8}$/.test(x.din) ? x.din : null, src.fileId],
    );
    if (!ins.affectedRows) continue;
    ctx.report.changes.push({ table: "rera_promoter_persons", entityId: `${ctx.reraId}:${ins.insertId}`, field: "_row", before: null, after: x, op: "insert" });
    await writeProv(ctx, "rera_promoter_persons", `${ctx.reraId}:${ins.insertId}`, "_row", x, src, 0.85);
    await audit(ctx, "dd.merge.person", "rera_registration", ctx.reraId, { name: x.name, designation: x.designation });
    if (x.din && /^\d{8}$/.test(x.din) && developerId) {
      await ctx.conn.query("INSERT IGNORE INTO directors (din, name) VALUES (?, ?)", [x.din, x.name.slice(0, 200)]);
      await ctx.conn.query("INSERT IGNORE INTO promoter_directors (developer_id, din, designation) VALUES (?, ?, ?)", [developerId, x.din, x.designation?.slice(0, 120) ?? null]);
    }
  }
}

/* ------------------------------------------------------------------ documents */

async function mergeDocuments(ctx: Ctx) {
  const c = ctx.cons.capture;
  const docs = c.documents.map((d) => ({ ...d, category: docCategory(d.section, d.type, d.fileName), name: (d.fileName ?? d.type ?? "document").slice(0, 300) }));
  if (c.ccNa.rows) {
    const rows = Array.isArray(getPath(ctx.cons.payload, "ccNa.rows")) ? (getPath(ctx.cons.payload, "ccNa.rows") as Record<string, unknown>[]) : [];
    rows.forEach((r, i) => {
      const parts = [cleanText(r.issuedTo) && `issued to ${cleanText(r.issuedTo)}`, cleanText(r.inNameOf) && `in the name of ${cleanText(r.inNameOf)}`, cleanText(r.date) && `dated ${cleanText(r.date)}`].filter(Boolean);
      docs.push({ section: "ccNa", type: "CC/NA", fileName: null, uploadedAt: null, category: "cc", name: `CC/NA row ${i + 1}${parts.length ? `: ${parts.join(", ")}` : " (details blank on the page)"}`.slice(0, 300) });
    });
  }
  if (!docs.length) return;
  const [existing] = await ctx.conn.query<RowDataPacket[]>("SELECT source_section, doc_type_raw, doc_name, uploaded_on FROM rera_documents WHERE rera_id = ?", [ctx.reraId]);
  const k = (s: string | null, t: string | null, n: string, u: string | null) => `${s ?? ""}|${(t ?? "").toUpperCase()}|${n.toUpperCase()}|${u ?? ""}`;
  const have = new Set(existing.map((e) => k(e.source_section, e.doc_type_raw, e.doc_name, e.uploaded_on ? String(e.uploaded_on).slice(0, 10) : null)));
  const add = docs.filter((d) => {
    const key = k(d.section, d.type, d.name, d.uploadedAt);
    if (have.has(key)) return false;
    have.add(key);
    return true;
  });
  ctx.report.unchanged += docs.length - add.length;
  const src = (sec: string) => sourceOf(ctx, sec);
  for (let i = 0; i < add.length; i += 200) {
    const part = add.slice(i, i + 200);
    await ctx.conn.query(
      `INSERT INTO rera_documents (rera_id, doc_category, doc_name, uploaded_on, fetch_status, source_file_id, source_section, doc_type_raw, added_by)
       VALUES ${part.map(() => "(?, ?, ?, ?, 'indexed', ?, ?, ?, ?)").join(", ")}`,
      part.flatMap((d) => [ctx.reraId, d.category, d.name, d.uploadedAt, src(d.section).fileId, d.section, d.type?.slice(0, 200) ?? null, ctx.userId]),
    );
  }
  for (const d of add) ctx.report.changes.push({ table: "rera_documents", entityId: ctx.reraId, field: d.category, before: null, after: d.name, op: "insert" });
  if (add.length) await audit(ctx, "dd.merge.documents", "rera_registration", ctx.reraId, { inserted: add.length, names: add.slice(0, 50).map((d) => d.name) });
}

/* ------------------------------------------------------------------ landowners / non-compliance / registered agents (046) */

/** Page sections stored row-by-row since migration 046 (owner request 2026-12-17: show the whole MahaRERA page). */
async function mergePageSections(ctx: Ctx) {
  const c = ctx.cons.capture;
  const fileOf = (sec: string) => sourceOf(ctx, sec).fileId;
  const eligibleRows = <T,>(list: T[], prefix: string) => list.flatMap((x, i) => (rowEligible(ctx, `${prefix}[${i}]`).ok ? [{ x, path: `${prefix}[${i}]` }] : []));

  const owners = eligibleRows(c.landowners.rows.filter((r) => r.name), "landowners.rows").map(({ x, path }) => ({
    path, values: { name: x.name!.slice(0, 300), owner_type: x.type?.slice(0, 120) ?? null, share_type: x.share?.slice(0, 120) ?? null, source_file_id: fileOf("landowners") },
  }));
  await syncRows(ctx, { table: "rera_landowners", key: ["name"], cols: ["name", "owner_type", "share_type", "source_file_id"] }, owners, "landowners");

  const nc = eligibleRows(c.nonCompliance.filter((r) => r.complaintNumber || r.appliedDate), "nonCompliance.rows").map(({ x, path }) => ({
    path, values: { complaint_no: x.complaintNumber?.slice(0, 60) ?? null, applied_on: x.appliedDate, order_text: x.order?.slice(0, 600) ?? null, source_file_id: fileOf("nonCompliance") },
  }));
  await syncRows(ctx, { table: "rera_non_compliance", key: ["complaint_no", "applied_on"], cols: ["complaint_no", "applied_on", "order_text", "source_file_id"] }, nc, "nonCompliance");

  const agents = eligibleRows(c.agents, "registeredAgents.rows").map(({ x, path }) => ({
    path, values: { agent_name: x.name.slice(0, 300), agent_rera_no: x.reraNo?.slice(0, 40) ?? null, professional_type: x.type?.slice(0, 60) ?? null, source_file_id: fileOf("registeredAgents") },
  }));
  await syncRows(ctx, { table: "rera_agents", key: ["agent_name"], cols: ["agent_name", "agent_rera_no", "professional_type", "source_file_id"] }, agents, "registeredAgents");
}

/* ------------------------------------------------------------------ complaints / appeals / declared cases → litigation */

async function mergeLegal(ctx: Ctx, developerId: number | null) {
  const c = ctx.cons.capture;
  const items: { forum: string; caseNo: string; filing: string | null; parties: string | null; status: string | null; caseType: string; summary: string; path: string }[] = [];
  c.complaints.rows.forEach((r, i) => {
    if (!r.no) return;
    items.push({ forum: "maharera_complaint", caseNo: r.no, filing: r.date, parties: [r.complainant, r.respondent].filter(Boolean).join(" vs ") || null, status: r.status, caseType: "MahaRERA complaint",
      summary: r.direction === "by_promoter" ? "Filed by the promoter (promoter-initiated)." : r.direction === "regulator" ? "MahaRERA suo-motu." : r.direction === "against_promoter" ? "Against the promoter." : "Parties do not clearly match the promoter (review).", path: `complaints.rows[${i}]` });
  });
  c.appeals.rows.forEach((r, i) => {
    if (!r.no) return;
    items.push({ forum: "maharera_appeal", caseNo: r.no, filing: r.date, parties: [r.appellant, r.respondent].filter(Boolean).join(" vs ") || null, status: r.status, caseType: "Appeal (MahaRERA Appellate Tribunal)", summary: r.complaintRef ? `Appeal against complaint ${r.complaintRef}.` : "Appeal.", path: `appeals.rows[${i}]` });
  });
  c.litigation.cases.forEach((r, i) => {
    if (!r.caseNumber) return;
    items.push({ forum: forumForCourt(r.court), caseNo: `${r.caseNumber}${r.year && !r.caseNumber.includes(r.year) ? ` of ${r.year}` : ""}`, filing: null, parties: null, status: r.status, caseType: `Declared on MahaRERA: ${r.court ?? "court"}`.slice(0, 160), summary: "Litigation declared by the promoter on the MahaRERA page.", path: `litigation.rows[${i}]` });
  });
  if (!items.length) return;
  if (adminHoldsSection(ctx.held, "litigation", ctx.reraId)) {
    ctx.report.skipped.push({ field: "litigation", reason: ADMIN_KEPT });
    return;
  }
  const [existing] = await ctx.conn.query<RowDataPacket[]>("SELECT forum, case_no FROM litigation WHERE rera_id = ?", [ctx.reraId]);
  const have = new Set(existing.map((e) => `${e.forum}|${String(e.case_no).toUpperCase()}`));
  let added = 0;
  for (const it of items) {
    const key = `${it.forum}|${it.caseNo.slice(0, 120).toUpperCase()}`;
    if (have.has(key)) {
      ctx.report.unchanged++;
      continue;
    }
    if (!rowEligible(ctx, it.path).ok) {
      ctx.report.skipped.push({ field: it.path, reason: "row under review" });
      continue;
    }
    have.add(key);
    const src = sourceOf(ctx, it.path);
    // Pending review: these become public legal records only after an editor accepts them (privacy of individual parties).
    const [ins] = await ctx.conn.query<ResultSetHeader>(
      `INSERT INTO litigation (rera_id, developer_id, forum, case_no, case_type, filing_date, parties, status, summary, match_method, match_confidence,
                               source_url, entry_kind, source_code, fetched_at, extraction_method, review_status, source_file_id, match_note)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'rera_no', 1.00, NULL, 'project_file', NULL, UTC_TIMESTAMP(), 'manual', 'pending', ?, ?)`,
      [ctx.reraId, developerId, it.forum, it.caseNo.slice(0, 120), it.caseType.slice(0, 160), it.filing, it.parties?.slice(0, 1000) ?? null, it.status?.slice(0, 120) ?? null,
        it.summary.slice(0, 600), src.fileId, srcLabel(src).slice(0, 500)],
    );
    added++;
    ctx.report.changes.push({ table: "litigation", entityId: String(ins.insertId), field: it.forum, before: null, after: it.caseNo, op: "insert" });
    await writeProv(ctx, "litigation", String(ins.insertId), "_row", { forum: it.forum, caseNo: it.caseNo }, src, 0.85);
  }
  if (added) await audit(ctx, "dd.merge.litigation", "rera_registration", ctx.reraId, { inserted: added });
}

/* ------------------------------------------------------------------ location */

/** Centroid for the 2 km check: locality / village name in geo_areas, else the pincode's default locality. */
export async function findCentroid(conn: PoolConnection, c: Capture): Promise<{ lat: number; lng: number; label: string } | null> {
  const names = [c.address.locality, c.address.village].filter((x): x is string => !!x).map((x) => x.replace(/\(.*?\)/g, "").trim()).filter(Boolean);
  for (const n of names) {
    const [[g]] = await conn.query<RowDataPacket[]>(
      `SELECT name, label_lat, label_lng FROM geo_areas WHERE label_lat IS NOT NULL AND level IN ('locality','micro_market','ward') AND (name = ? OR slug = ?) ORDER BY FIELD(level, 'locality', 'micro_market', 'ward') LIMIT 1`,
      [n, n.toLowerCase().replace(/[^a-z0-9]+/g, "-")],
    );
    if (g) return { lat: Number(g.label_lat), lng: Number(g.label_lng), label: `${g.name} (locality)` };
  }
  if (c.address.pincode) {
    const [[g]] = await conn.query<RowDataPacket[]>(
      `SELECT a.name, a.label_lat, a.label_lng FROM pincodes p JOIN geo_areas a ON a.id = p.default_locality_id WHERE p.pincode = ? AND a.label_lat IS NOT NULL`, [c.address.pincode],
    );
    if (g) return { lat: Number(g.label_lat), lng: Number(g.label_lng), label: `${g.name} (pincode ${c.address.pincode})` };
    // Pincode centroid = median of the already verified / approved project pins in that pincode (needs ≥ 3).
    const [pts] = await conn.query<RowDataPacket[]>(
      `SELECT lat, lng FROM projects p WHERE pincode = ? AND ${hasSitePinSql()} AND lat IS NOT NULL`, [c.address.pincode],
    );
    if (pts.length >= 3) {
      const med = (xs: number[]) => {
        const s = xs.slice().sort((a, b) => a - b);
        return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
      };
      return { lat: med(pts.map((p) => Number(p.lat))), lng: med(pts.map((p) => Number(p.lng))), label: `pincode ${c.address.pincode} (median of ${pts.length} mapped projects)` };
    }
  }
  return null;
}

async function locationFinding(ctx: Ctx, title: string, detail: string) {
  const [[dup]] = await ctx.conn.query<RowDataPacket[]>("SELECT id FROM research_findings WHERE rera_id = ? AND finding_type = 'location_check' AND title = ?", [ctx.reraId, title]);
  if (dup) return;
  await ctx.conn.query(
    `INSERT INTO research_findings (rera_id, finding_type, nature, severity, title, detail, source_url, source_name, fetched_at)
     VALUES (?, 'location_check', 'informational', 'low', ?, ?, NULL, ?, UTC_TIMESTAMP())`,
    [ctx.reraId, title.slice(0, 400), detail, MAHARERA_ASSESSMENT_SHORT],
  );
  ctx.report.changes.push({ table: "research_findings", entityId: ctx.reraId, field: "location_check", before: null, after: title, op: "insert" });
  await audit(ctx, "dd.merge.location_finding", "rera_registration", ctx.reraId, { title });
}

async function mergeLocation(ctx: Ctx, projectId: number | null) {
  const c = ctx.cons.capture;
  const co = c.address.coords;
  const src = sourceOf(ctx, "address");
  // A project that already has a map location (approved candidate, editor pin) is settled: no new candidate,
  // no new location-research row. Re-runs therefore never re-flag or duplicate reviewed locations.
  if (projectId) {
    const [[p]] = await ctx.conn.query<RowDataPacket[]>("SELECT location_status, location_accuracy_m FROM projects WHERE id = ?", [projectId]);
    if (p && p.location_status !== "pending" && (p.location_status === "verified" || !isAreaPin(p.location_accuracy_m))) {
      ctx.report.location = { action: "exists", reason: `project already located (${p.location_status})` };
      return;
    }
  }
  if (!co.ok) {
    const why = co.reason === "zero" || co.reason === "missing" ? "coordinates missing" : `coordinates invalid (${co.reason})`;
    ctx.report.location = { action: "flagged", reason: why };
    await locationFinding(ctx, `MahaRERA page: ${why}`, `Latitude/longitude on the page: ${c.address.coordsRaw.lat ?? "blank"}, ${c.address.coordsRaw.lng ?? "blank"} (${srcLabel(src)}). Needs location research; never pinned.`);
    return;
  }
  if (ctx.cons.sharedCoordinate) {
    ctx.report.location = { action: "flagged", reason: "same coordinates appear on another registration (suspect)" };
    await locationFinding(ctx, "MahaRERA page: coordinates shared with another registration", `${co.lat}, ${co.lng} also appear on another registration's page; not applied (${srcLabel(src)}).`);
    return;
  }
  if (!eligible(ctx, "address.latitude").ok || !eligible(ctx, "address.longitude").ok) {
    ctx.report.location = { action: "flagged", reason: "coordinates under review" };
    return;
  }
  if (!projectId) {
    ctx.report.location = { action: "none", reason: "registration has no linked project" };
    return;
  }
  const centroid = await findCentroid(ctx.conn, c);
  const dist = centroid ? Math.round(distanceM(co.lat, co.lng, centroid.lat, centroid.lng)) : null;
  if (dist != null && dist > LOCATION_RADIUS_M) {
    ctx.report.location = { action: "flagged", reason: `${dist} m from ${centroid!.label} (> ${LOCATION_RADIUS_M} m)`, distanceM: dist };
    await locationFinding(ctx, "MahaRERA page: coordinates far from the stated locality", `${co.lat}, ${co.lng} are ${dist} m from ${centroid!.label}; not proposed (${srcLabel(src)}).`);
    return;
  }
  const lat = Math.round(co.lat * 1e6) / 1e6, lng = Math.round(co.lng * 1e6) / 1e6;
  const ref = `${MAHARERA_ASSESSMENT_SHORT} ${ctx.reraId} (${lat}, ${lng})`.slice(0, 1000);
  const [[exists]] = await ctx.conn.query<RowDataPacket[]>("SELECT id FROM location_candidates WHERE project_id = ? AND source_ref = ?", [projectId, ref]);
  if (exists) {
    ctx.report.location = { action: "exists", reason: "candidate already proposed", distanceM: dist };
    return;
  }
  const [[s]] = await ctx.conn.query<RowDataPacket[]>("SELECT id FROM sources WHERE code = ?", [SCREENSHOT_SOURCE]);
  const score = centroid ? CANDIDATE_SCORE_PASS : CANDIDATE_SCORE_NO_CENTROID;
  const [ins] = await ctx.conn.query<ResultSetHeader>(
    `INSERT INTO location_candidates (project_id, lat, lng, method, score, evidence_json, source_id, source_ref) VALUES (?, ?, ?, 'maharera_screenshot', ?, ?, ?, ?)`,
    [projectId, lat, lng, score, JSON.stringify({
      method: "maharera_screenshot", reraId: ctx.reraId, fileId: src.fileId, file: MAHARERA_ASSESSMENT_LABEL, tile: null, latRaw: c.address.coordsRaw.lat, lngRaw: c.address.coordsRaw.lng,
      centroidCheck: centroid ? { label: centroid.label, distanceM: dist, withinM: LOCATION_RADIUS_M, pass: true } : { status: "unavailable" },
      osmName: `MahaRERA page lat/long (${ctx.reraId})`, candidatesForKey: 1,
    }), s.id, ref],
  );
  ctx.report.location = { action: "candidate", reason: centroid ? `within ${dist} m of ${centroid.label}` : "no centroid available for the 2 km check (lower score)", distanceM: dist };
  ctx.report.changes.push({ table: "location_candidates", entityId: String(ins.insertId), field: "candidate", before: null, after: { lat, lng, score }, op: "insert" });
  await audit(ctx, "dd.merge.location_candidate", "project", String(projectId), { candidateId: ins.insertId, lat, lng, score, reraId: ctx.reraId, centroid, distanceM: dist });
}

/* ------------------------------------------------------------------ entry point */

/** opts.only = "location": only the coordinate check → location candidate / location research finding (no rera_* writes). */
export async function mergeProject(cons: Consolidated, opts: { dryRun: boolean; userId?: number | null; only?: "location" }): Promise<MergeReport> {
  const report: MergeReport = {
    registrationNo: cons.registrationNo, dryRun: opts.dryRun, projectId: null, newProjectCandidate: false,
    changes: [], unchanged: 0, skipped: [], conflicts: [], location: { action: "none", reason: "" },
  };
  const conn = await pool().getConnection();
  try {
    await conn.beginTransaction();
    const [[reg]] = await conn.query<RowDataPacket[]>("SELECT rera_id, project_id, developer_id FROM rera_registrations WHERE rera_id = ? FOR UPDATE", [cons.registrationNo]);
    if (!reg) {
      report.newProjectCandidate = true;
      const fileIds = cons.captures.map((c) => c.fileId).join(",");
      await conn.query(
        `INSERT INTO dd_new_project_candidates (registration_no, project_name, promoter_name, file_ids) VALUES (?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE project_name = VALUES(project_name), promoter_name = VALUES(promoter_name), file_ids = VALUES(file_ids), last_seen = UTC_TIMESTAMP()`,
        [cons.registrationNo, cons.capture.basic.projectName?.slice(0, 400) ?? null, cons.capture.promoter.name?.slice(0, 400) ?? null, fileIds.slice(0, 500)],
      );
      await conn.query("INSERT INTO audit_log (actor_id, action, entity_type, entity_id, diff_json) VALUES (?, 'dd.new_project_candidate', 'rera_registration', ?, ?)", [
        opts.userId ?? null, cons.registrationNo, JSON.stringify({ files: fileIds }),
      ]);
    } else {
      const [[s]] = await conn.query<RowDataPacket[]>("SELECT id FROM sources WHERE code = ?", [PROJECT_FILE_SOURCE]);
      if (!s) throw new Error("Source 'project_file' is missing; apply migration 027.");
      const dev = reg.developer_id == null ? null : Number(reg.developer_id);
      const ctx: Ctx = {
        conn, reraId: reg.rera_id, userId: opts.userId ?? null, projectFileSourceId: Number(s.id), report, cons,
        states: await loadStates(conn, cons.captures.map((c) => c.fileId)),
        held: await loadHeld(conn, reg.rera_id, dev),
      };
      report.projectId = reg.project_id == null ? null : Number(reg.project_id);
      if (opts.only !== "location") {
        await mergeDetails(ctx);
        await mergeRows(ctx);
        await mergePromoter(ctx, dev);
        await mergeDocuments(ctx);
        await mergePageSections(ctx);
        await mergeLegal(ctx, dev);
      }
      await mergeLocation(ctx, report.projectId);
    }
    if (opts.dryRun) await conn.rollback();
    else await conn.commit();
  } catch (e) {
    await conn.rollback().catch(() => {});
    throw e;
  } finally {
    conn.release();
  }
  return report;
}

/** Human-readable diff for --dry-run. */
export function formatReport(r: MergeReport): string {
  const lines = [`${r.registrationNo}${r.newProjectCandidate ? "  NEW PROJECT CANDIDATE (not created)" : ""}${r.dryRun ? "  [dry-run]" : ""}`];
  for (const c of r.changes) lines.push(`  ${c.op.padEnd(7)} ${c.table}.${c.field} ${c.entityId !== r.registrationNo ? `(${c.entityId}) ` : ""}${c.op === "update" ? `${JSON.stringify(c.before)} → ` : ""}${JSON.stringify(c.after)?.slice(0, 160)}`);
  for (const c of r.conflicts) lines.push(`  CONFLICT ${c.field}: ours ${JSON.stringify(c.ours)?.slice(0, 80)} vs ${JSON.stringify(c.theirs)?.slice(0, 80)} (${c.source})`);
  for (const s of r.skipped) lines.push(`  skip    ${s.field}: ${s.reason}`);
  lines.push(`  location: ${r.location.action} ${r.location.reason}`);
  lines.push(`  unchanged: ${r.unchanged}`);
  return lines.join("\n");
}

