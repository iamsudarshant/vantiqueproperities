/**
 * Pure (DB-free) parsing, normalisation and QA for the AskRera "MahaRERA registered projects" CSV.
 * Nothing here invents values: blanks stay null and are reported.
 */
import { parse } from "csv-parse/sync";
import { RERA_ID_PATTERN } from "../format";

export const EXPECTED_COLUMNS = [
  "rera_id", "project_name", "promoter_name", "project_type", "status", "district", "taluka",
  "pincode", "registration_date", "original_completion", "proposed_completion", "total_units", "as_of",
] as const;

export type RawRow = Record<(typeof EXPECTED_COLUMNS)[number], string>;

export type ReraStatus = "ongoing" | "ongoing_extended" | "completed" | "lapsed" | "deregistered" | "abeyance" | "unknown";
export type ProjectType = "residential" | "commercial" | "mixed" | "plotted" | "others";

export type NormalizedRow = {
  rowNum: number;
  reraId: string;
  registeredName: string;
  promoterName: string | null;
  promoterKey: string | null;
  projectTypeRaw: string;
  projectType: ProjectType | null;
  status: ReraStatus;
  rawDistrict: string;
  rawTaluka: string;
  pincode: string | null;
  registrationDate: string | null;
  originalCompletion: string | null;
  proposedCompletion: string | null;
  totalUnits: number | null;
  asOf: string;
  qaFlags: string[];
};

export type RowError = { rowNum: number; reraId: string; error: string };

/** MMR scope (owner decision 2026-11-16): four districts in full + Raigad MMR talukas. */
export const MMR_FULL_DISTRICTS = new Set(["Mumbai City", "Mumbai Suburban", "Thane", "Palghar"]);
export const RAIGAD_MMR_TALUKAS = new Set(["Panvel", "Uran", "Karjat", "Khalapur", "Pen", "Alibag"]);
const RAIGAD_ALIASES = new Set(["Raigarh", "Raigad"]);

export function isInMmrScope(rawDistrict: string, rawTaluka: string): boolean {
  if (MMR_FULL_DISTRICTS.has(rawDistrict)) return true;
  return RAIGAD_ALIASES.has(rawDistrict) && RAIGAD_MMR_TALUKAS.has(rawTaluka);
}

const TYPE_MAP: Record<string, ProjectType> = {
  "residential / group housing": "residential",
  commercial: "commercial",
  mixed: "mixed",
  plotted: "plotted",
  others: "others",
};

const STATUSES: ReadonlySet<string> = new Set(["ongoing", "ongoing_extended", "completed", "lapsed", "deregistered", "abeyance"]);

/** Upper-case alphanumerics only - used to match the same promoter/project spelled differently. */
export function normalizeKey(s: string): string {
  return s.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

export function slugify(s: string, maxLen = 80): string {
  return s
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, maxLen)
    .replace(/-+$/g, "");
}

export function projectSlug(name: string, reraId: string): string {
  const base = slugify(name, 80) || "project";
  return `${base}-${reraId.toLowerCase()}`;
}

function isoDate(v: string): string | null {
  const s = v.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const d = new Date(`${s}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s ? null : s;
}

const PLACEHOLDER_NAME = /\b(plot\s*no|survey\s*no|s\.?\s*no\.?|gat\s*no|cts\s*no|sector\s*-)/i;
const MMR_PIN_PREFIXES = ["400", "401", "402", "410", "421"];

export function normalizeRow(raw: RawRow, rowNum: number): NormalizedRow | RowError {
  const reraId = (raw.rera_id ?? "").trim().toUpperCase();
  if (!RERA_ID_PATTERN.test(reraId)) return { rowNum, reraId, error: "invalid_rera_id" };
  const registeredName = (raw.project_name ?? "").trim();
  if (!registeredName) return { rowNum, reraId, error: "missing_project_name" };
  const asOf = isoDate(raw.as_of ?? "");
  if (!asOf) return { rowNum, reraId, error: "invalid_as_of" };

  const flags: string[] = [];
  const promoter = (raw.promoter_name ?? "").trim();
  if (!promoter) flags.push("missing_promoter");

  const typeRaw = (raw.project_type ?? "").trim();
  const projectType = TYPE_MAP[typeRaw.toLowerCase()] ?? null;
  if (!projectType) flags.push("unknown_project_type");

  const statusRaw = (raw.status ?? "").trim().toLowerCase();
  const status: ReraStatus = STATUSES.has(statusRaw) ? (statusRaw as ReraStatus) : "unknown";
  if (status === "unknown") flags.push("unknown_status");

  const pinRaw = (raw.pincode ?? "").trim();
  const pincode = /^[1-9]\d{5}$/.test(pinRaw) ? pinRaw : null;
  if (!pincode) flags.push("invalid_or_missing_pincode");
  else if (!MMR_PIN_PREFIXES.includes(pincode.slice(0, 3))) flags.push("pincode_outside_mmr_ranges");

  const rawDistrict = (raw.district ?? "").trim();
  const rawTaluka = (raw.taluka ?? "").trim();
  if (rawDistrict === "Thane" && pincode?.startsWith("4102")) flags.push("thane_district_with_panvel_pincode");

  const registrationDate = isoDate(raw.registration_date ?? "");
  const originalCompletion = isoDate(raw.original_completion ?? "");
  const proposedCompletion = isoDate(raw.proposed_completion ?? "");
  if (!originalCompletion) flags.push("missing_original_completion");
  if (originalCompletion && proposedCompletion && proposedCompletion < originalCompletion) flags.push("proposed_before_original_completion");
  if (registrationDate && originalCompletion && originalCompletion < registrationDate) flags.push("completion_before_registration");
  if ((status === "ongoing" || status === "ongoing_extended") && proposedCompletion && proposedCompletion < asOf) {
    flags.push("completion_date_passed");
  }

  const unitsRaw = (raw.total_units ?? "").trim();
  let totalUnits: number | null = null;
  if (unitsRaw) {
    const n = Number(unitsRaw);
    if (Number.isInteger(n) && n > 0) totalUnits = n;
    else flags.push("invalid_total_units");
  }
  if (totalUnits !== null && totalUnits > 3000) flags.push("very_large_unit_count");
  if (PLACEHOLDER_NAME.test(registeredName)) flags.push("placeholder_like_name");

  return {
    rowNum,
    reraId,
    registeredName,
    promoterName: promoter || null,
    promoterKey: promoter ? normalizeKey(promoter) || null : null,
    projectTypeRaw: typeRaw,
    projectType,
    status,
    rawDistrict,
    rawTaluka,
    pincode,
    registrationDate,
    originalCompletion,
    proposedCompletion,
    totalUnits,
    asOf,
    qaFlags: flags,
  };
}

export type ParseResult = {
  totalRows: number;
  inScope: NormalizedRow[];
  outOfScope: number;
  errors: RowError[];
  duplicateIds: string[];
  asOf: string | null;
};

/** Parse the CSV text, validate columns, normalise rows and keep only MMR-scope rows. */
export function parseMahareraCsv(text: string): ParseResult {
  const records = parse(text, { columns: true, skip_empty_lines: true, bom: true, trim: false }) as RawRow[];
  if (records.length === 0) throw new Error("The file has no data rows.");
  const header = Object.keys(records[0]);
  const missing = EXPECTED_COLUMNS.filter((c) => !header.includes(c));
  if (missing.length) throw new Error(`Missing expected column(s): ${missing.join(", ")}`);

  const inScope: NormalizedRow[] = [];
  const errors: RowError[] = [];
  const seen = new Set<string>();
  const duplicateIds: string[] = [];
  const asOfValues = new Set<string>();
  let outOfScope = 0;

  records.forEach((raw, i) => {
    const rowNum = i + 2; // 1-based, plus header line
    const n = normalizeRow(raw, rowNum);
    if ("error" in n) {
      errors.push(n);
      return;
    }
    asOfValues.add(n.asOf);
    if (!isInMmrScope(n.rawDistrict, n.rawTaluka)) {
      outOfScope++;
      return;
    }
    if (seen.has(n.reraId)) {
      duplicateIds.push(n.reraId);
      return;
    }
    seen.add(n.reraId);
    inScope.push(n);
  });

  if (asOfValues.size > 1) throw new Error(`File mixes snapshot dates: ${[...asOfValues].join(", ")}`);
  return { totalRows: records.length, inScope, outOfScope, errors, duplicateIds, asOf: [...asOfValues][0] ?? null };
}

/** Status precedence used to roll registrations up into a project status. */
const STATUS_RANK: Record<ReraStatus, number> = {
  ongoing: 6, ongoing_extended: 5, abeyance: 4, completed: 3, lapsed: 2, deregistered: 1, unknown: 0,
};

export function rollupStatus(statuses: ReraStatus[]): ReraStatus {
  return statuses.reduce<ReraStatus>((best, s) => (STATUS_RANK[s] > STATUS_RANK[best] ? s : best), "unknown");
}

/** Fields compared on re-import; a change creates a registration_status_history row. */
export const TRACKED_FIELDS = [
  "registeredName", "promoterName", "projectTypeRaw", "status", "rawDistrict", "rawTaluka", "pincode",
  "registrationDate", "originalCompletion", "proposedCompletion", "totalUnits",
] as const;
export type TrackedField = (typeof TRACKED_FIELDS)[number];

export type FieldChange = { reraId: string; field: TrackedField; oldValue: string | null; newValue: string | null };

export function diffRow(prev: Partial<Record<TrackedField, string | number | null>>, next: NormalizedRow): FieldChange[] {
  const changes: FieldChange[] = [];
  for (const f of TRACKED_FIELDS) {
    const a = prev[f] == null ? null : String(prev[f]);
    const b = next[f] == null ? null : String(next[f]);
    if (a !== b) changes.push({ reraId: next.reraId, field: f, oldValue: a, newValue: b });
  }
  return changes;
}
