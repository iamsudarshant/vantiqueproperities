/**
 * Phase 6 step 4: random sample for manual re-verification against live sources, and the audit result from
 * returned CSVs. Pure helpers (sampling, CSV) plus one DB loader.
 */
import type { QueryFn } from "./load";

/** Deterministic PRNG (mulberry32) so a sample can be reproduced from its seed. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function seedFromString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** Picks ceil(rate × n) distinct items (at least 1 when n > 0) with a seeded Fisher–Yates shuffle. */
export function sample<T>(items: T[], rate: number, seed: number): T[] {
  if (!items.length) return [];
  const k = Math.min(items.length, Math.max(1, Math.ceil(items.length * rate)));
  const a = [...items];
  const r = rng(seed);
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a.slice(0, k);
}

export function csvCell(v: unknown): string {
  if (v == null) return "";
  const s = String(v);
  // Neutralise spreadsheet formulas (CSV injection) and quote when needed.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function toCsv(header: string[], rows: unknown[][]): string {
  return [header.map(csvCell).join(","), ...rows.map((r) => r.map(csvCell).join(","))].join("\r\n") + "\r\n";
}

/** Minimal RFC 4180 parser (quoted fields, doubled quotes, CRLF/LF). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); rows.push(row); row = []; cell = "";
    } else cell += c;
  }
  if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((x) => x !== ""));
}

export const AUDIT_HEADER = [
  "sample_id", "rera_id", "project_name", "section", "field", "stored_value", "source_name", "fetched_at", "verify_at",
  "auditor_verdict", "auditor_value", "auditor_notes", "audited_by", "audited_on",
];

export const VERDICTS = ["correct", "incorrect", "missing_on_source", "unverifiable"] as const;

const PORTAL = "https://maharerait.maharashtra.gov.in/";

/** One CSV row per (project, field) for the sampled RERA IDs. Registry + regulatory-detail fields + section summaries. */
export async function auditRows(q: QueryFn, reraIds: string[]): Promise<unknown[][]> {
  if (!reraIds.length) return [];
  const P = reraIds.map(() => "?").join(",");
  const [regs, details, counts, prov] = await Promise.all([
    q<Record<string, unknown>>(
      `SELECT r.rera_id, r.registered_name, r.promoter_name_raw, r.project_type_raw, r.status, r.raw_district, r.raw_taluka, r.pincode,
              DATE_FORMAT(r.registration_date,'%Y-%m-%d') registration_date, DATE_FORMAT(r.original_completion,'%Y-%m-%d') original_completion,
              DATE_FORMAT(r.proposed_completion,'%Y-%m-%d') proposed_completion, r.total_units, DATE_FORMAT(r.snapshot_as_of,'%Y-%m-%d') snap, s.name source_name
         FROM rera_registrations r JOIN sources s ON s.id = r.source_id WHERE r.rera_id IN (${P}) ORDER BY r.rera_id`,
      reraIds,
    ),
    q<Record<string, unknown>>(`SELECT * FROM rera_project_details WHERE rera_id IN (${P})`, reraIds),
    q<Record<string, unknown>>(
      `SELECT r.rera_id,
              (SELECT COUNT(*) FROM rera_buildings b WHERE b.rera_id = r.rera_id) buildings,
              (SELECT SUM(total_units) FROM rera_unit_types u WHERE u.rera_id = r.rera_id) unit_type_total,
              (SELECT SUM(booked_units) FROM rera_unit_types u WHERE u.rera_id = r.rera_id) unit_type_booked,
              (SELECT SUM(total) FROM rera_parking p WHERE p.rera_id = r.rera_id) parking_total,
              (SELECT COUNT(*) FROM rera_documents d WHERE d.rera_id = r.rera_id) documents
         FROM rera_registrations r WHERE r.rera_id IN (${P})`,
      reraIds,
    ),
    q<Record<string, unknown>>(
      `SELECT entity_id, field_name, source_name, DATE_FORMAT(retrieved_at,'%Y-%m-%d') retrieved_at FROM field_provenance
        WHERE is_current = 1 AND entity_type = 'rera_project_details' AND entity_id IN (${P})`,
      reraIds,
    ),
  ]);
  const out: unknown[][] = [];
  let n = 0;
  const DETAIL = ["planning_authority", "land_area_sqm", "sanctioned_builtup_sqm", "cts_survey_no", "village", "latitude", "longitude", "extension_count", "litigation_declared", "has_financial_encumbrance", "last_rera_update"];
  for (const r of regs) {
    const id = String(r.rera_id);
    const add = (section: string, field: string, value: unknown, source: unknown, fetched: unknown) =>
      out.push([`${id}-${String(++n).padStart(4, "0")}`, id, r.registered_name, section, field, value == null ? "(not captured)" : value, source, fetched, `${PORTAL} (search ${id})`, "", "", "", "", ""]);
    for (const f of ["registered_name", "promoter_name_raw", "project_type_raw", "status", "raw_district", "raw_taluka", "pincode", "registration_date", "original_completion", "proposed_completion", "total_units"]) {
      add("registry", f, r[f], r.source_name, r.snap);
    }
    const d = details.find((x) => x.rera_id === id);
    if (d) {
      for (const f of DETAIL) {
        const p = prov.find((x) => x.entity_id === id && x.field_name === f);
        add("details", f, d[f] == null ? null : String(d[f]).replace(/ 00:00:00$/, ""), p?.source_name ?? "MahaRERA project page", p?.retrieved_at ?? "");
      }
    }
    const c = counts.find((x) => x.rera_id === id);
    if (c && Number(c.buildings) > 0) add("buildings", "building_count", c.buildings, "MahaRERA project page", "");
    if (c && c.unit_type_total != null) {
      add("unit_types", "sum_total_units", c.unit_type_total, "MahaRERA apartment summary", "");
      add("unit_types", "sum_booked_units", c.unit_type_booked, "MahaRERA apartment summary", "");
    }
    if (c && c.parking_total != null) add("parking", "sum_total", c.parking_total, "MahaRERA parking details", "");
    if (c && Number(c.documents) > 0) add("documents", "document_count", c.documents, "MahaRERA document index", "");
  }
  return out;
}

export type AuditResult = { file: string; rows: number; judged: number; correct: number; incorrect: number; missingOnSource: number; unverifiable: number; accuracy: number | null };

/** Field accuracy from a returned audit CSV: correct / (correct + incorrect + missing_on_source). Blank and unverifiable are excluded. */
export function auditResult(file: string, csv: string): AuditResult {
  const rows = parseCsv(csv);
  const head = rows[0] ?? [];
  const vi = head.indexOf("auditor_verdict");
  const body = rows.slice(1);
  const v = (x: string) => body.filter((r) => (r[vi] ?? "").trim().toLowerCase() === x).length;
  const correct = v("correct");
  const incorrect = v("incorrect");
  const missingOnSource = v("missing_on_source");
  const unverifiable = v("unverifiable");
  const judged = correct + incorrect + missingOnSource;
  return { file, rows: body.length, judged, correct, incorrect, missingOnSource, unverifiable, accuracy: judged ? correct / judged : null };
}
