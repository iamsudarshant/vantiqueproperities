/** Pure mapping helpers used by merge.ts (unit-tested). */

export function docCategory(section: string, type: string | null, name: string | null): string {
  const t = (type ?? "").toLowerCase();
  if (section === "proformaAllotment" || section === "proformaAgreementForSale") return "other";
  if (/legal title|title report|title certificate/.test(t)) return "title_report";
  if (/^\d*\s*declaration/.test(t)) return "other";
  if (/commencement/.test(t)) return "cc";
  if (/occupan|completion certificate/.test(t)) return "oc";
  if (/encumbrance/.test(t)) return "encumbrance";
  if (/layout/.test(t)) return "layout_plan";
  if (/building plan|sanction/.test(t)) return "sanctioned_plan";
  if (/registration certificate/.test(t)) return "registration_certificate";
  if (/form ?1\b/.test(t)) return "form1";
  if (/form ?2\b/.test(t)) return "form2";
  if (/form ?3\b/.test(t)) return "form3";
  void name;
  return "other";
}

export function forumForCourt(court: string | null): "nclt" | "high_court" | "consumer_commission" | "ecourts_district" {
  const s = (court ?? "").toLowerCase();
  if (/nclt|company law|insolvency/.test(s)) return "nclt";
  if (/high court/.test(s)) return "high_court";
  if (/consumer/.test(s)) return "consumer_commission";
  return "ecourts_district";
}

/* ------------------------------------------------------------------ admin-edit priority (owner request 2026-11-18) */

/**
 * field_provenance.source_type of a value an editor typed in Admin → Projects → [id]. Automated merges (dd:merge, the
 * registry import, the legal collector, the enrichment pipeline) never overwrite such a value; only another admin edit does.
 */
export const ADMIN_EDIT_SOURCE_TYPE = "admin_edit";
/** field_name of the section lock: an admin added, edited or removed rows of this table for the registration. */
export const SECTION_LOCK_FIELD = "_rows";
/** field_name of a row's provenance (as written by dd:merge and the admin editor). */
export const ROW_FIELD = "_row";

export const heldKey = (entityType: string, entityId: string, field: string) => `${entityType}|${entityId}|${field}`;

/** Current admin-edit provenance rows → lookup set (entity_type|entity_id|field_name). */
export function heldSet(rows: { entity_type: string; entity_id: string; field_name: string }[]): Set<string> {
  return new Set(rows.map((r) => heldKey(r.entity_type, r.entity_id, r.field_name)));
}

/** A scalar value held by an admin edit. */
export function adminHoldsField(held: ReadonlySet<string>, entityType: string, entityId: string, field: string): boolean {
  return held.has(heldKey(entityType, entityId, field));
}

/** A row section (table × registration) held by an admin: the section lock, or any of its rows edited by an admin. */
export function adminHoldsSection(held: ReadonlySet<string>, table: string, reraId: string): boolean {
  if (held.has(heldKey(table, reraId, SECTION_LOCK_FIELD))) return true;
  const prefix = `${table}|${reraId}:`;
  for (const k of held) if (k.startsWith(prefix) && k.endsWith(`|${ROW_FIELD}`)) return true;
  return false;
}

/**
 * dd:merge rule for a differing current value: keep it (true) or replace it (false).
 *  - an admin edit is always kept (whatever its confidence);
 *  - an earlier dd:merge value ('project_file') is replaced by the newer capture;
 *  - any other source is kept when its confidence is ≥ the incoming one (never downgrade).
 */
export function mergeKeepsExisting(current: { sourceType: string | null; confidence: number } | null, incomingConfidence: number): boolean {
  if (current?.sourceType === ADMIN_EDIT_SOURCE_TYPE) return true;
  if (current?.sourceType === "project_file") return false;
  return (current?.confidence ?? 0.5) >= incomingConfidence;
}
