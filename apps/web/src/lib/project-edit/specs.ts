/**
 * Admin → Projects → [id]: what an editor can change, and how typed values are validated (owner request 2026-11-18:
 * "all the data which are present in project details page and permission to edit anything").
 *
 * Pure and client-safe (no DB): the editor forms render from these specs and the server actions validate with them.
 * Values are never invented: an empty input stores NULL ("Unavailable" on the public page), nothing is defaulted.
 */
import { z } from "zod";
import { STATUS_LABEL, TYPE_LABEL } from "@/lib/filters";

export type FieldType = "text" | "textarea" | "int" | "decimal" | "date" | "bool" | "enum" | "url";
export type Option = readonly [value: string, label: string];

export type FieldSpec = {
  col: string;
  label: string;
  type: FieldType;
  required?: boolean;
  /** text: max length; numbers: max value. */
  max?: number;
  /** numbers: min value (default 0). */
  min?: number;
  options?: readonly Option[];
  hint?: string;
  pattern?: RegExp;
  patternMsg?: string;
  /** Store upper-case (IFSC, CIN, DIN…). */
  upper?: boolean;
  /** Full-width in the form grid. */
  wide?: boolean;
};

export type Value = string | number | null;
export type Values = Record<string, Value>;
export type FieldErrors = Record<string, string>;

type Refine = (v: Values) => FieldErrors | null;

/* ------------------------------------------------------------------ options */

const STATUS_OPTIONS: Option[] = ["ongoing", "ongoing_extended", "completed", "lapsed", "deregistered", "abeyance", "unknown"].map((s) => [s, STATUS_LABEL[s] ?? s] as const);
const TYPE_OPTIONS: Option[] = ["residential", "commercial", "mixed", "plotted", "others"].map((s) => [s, TYPE_LABEL[s] ?? s] as const);
export const FORUM_OPTIONS: Option[] = [
  ["maharera_complaint", "MahaRERA complaint"],
  ["maharera_appeal", "Appeal (Appellate Tribunal)"],
  ["ecourts_district", "District / civil court"],
  ["high_court", "Bombay High Court"],
  ["nclt", "NCLT"],
  ["ibbi", "IBBI"],
  ["consumer_commission", "Consumer commission"],
];
export const REVIEW_OPTIONS: Option[] = [
  ["pending", "Pending review (hidden publicly)"],
  ["accepted", "Accepted (shown publicly)"],
  ["rejected", "Rejected / removed (hidden)"],
];
const ROLE_OPTIONS: Option[] = [
  ["architect", "Architect"], ["engineer", "Engineer"], ["chartered_accountant", "Chartered accountant"], ["contractor", "Contractor"], ["other", "Other"],
];

/* ------------------------------------------------------------------ helpers */

const text = (col: string, label: string, max: number, extra: Partial<FieldSpec> = {}): FieldSpec => ({ col, label, type: "text", max, ...extra });
const area = (col: string, label: string): FieldSpec => ({ col, label, type: "decimal", max: 9_999_999_999, hint: "Square metres, as filed." });
const count = (col: string, label: string, max = 100_000): FieldSpec => ({ col, label, type: "int", max });
const date = (col: string, label: string, extra: Partial<FieldSpec> = {}): FieldSpec => ({ col, label, type: "date", ...extra });
const bool = (col: string, label: string, extra: Partial<FieldSpec> = {}): FieldSpec => ({ col, label, type: "bool", ...extra });
const PINCODE: Partial<FieldSpec> = { pattern: /^\d{6}$/, patternMsg: "Six digits, e.g. 400064." };
const CIN_RE = /^([LU]\d{5}[A-Z]{2}\d{4}[A-Z]{3}\d{6}|[A-Z]{3}-\d{4})$/;

const dateOrder = (from: string, to: string, msg: string): Refine => (v) =>
  v[from] != null && v[to] != null && String(v[to]) < String(v[from]) ? { [to]: msg } : null;

/* ------------------------------------------------------------------ scalar groups */

export type GroupTable = "rera_registrations" | "rera_project_details" | "developers";

export type GroupSpec = { key: string; table: GroupTable; title: string; description?: string; fields: FieldSpec[]; refine?: Refine };

export const GROUPS = {
  registration: {
    key: "registration", table: "rera_registrations", title: "Registration (registry record)",
    description: "Status, completion dates, units and type here drive the project's headline facts, filters and map.",
    fields: [
      text("registered_name", "Registered name", 400, { required: true, wide: true }),
      text("promoter_name_raw", "Promoter (as registered)", 400, { wide: true }),
      { col: "status", label: "Registry status", type: "enum", required: true, options: STATUS_OPTIONS },
      { col: "project_type", label: "Project type", type: "enum", options: TYPE_OPTIONS },
      text("project_type_raw", "Project type (as filed)", 80),
      date("registration_date", "Registration date"),
      date("original_completion", "Original completion date", { hint: "Committed at registration." }),
      date("proposed_completion", "Current committed completion date", { hint: "Latest date after any extension." }),
      count("total_units", "Total units"),
      text("pincode", "Pincode", 6, PINCODE),
    ],
  },
  status: {
    key: "status", table: "rera_project_details", title: "Status & planning (MahaRERA page)",
    fields: [
      text("project_status_text", "Status shown on the MahaRERA page", 60),
      text("planning_authority", "Planning authority", 200),
      text("planning_authority_full_name", "Planning authority (full name)", 300, { wide: true }),
      date("original_completion", "Original completion (MahaRERA page)"),
      date("revised_completion", "Revised completion (MahaRERA page)", { hint: "Must not be before the original completion." }),
      count("extension_count", "Number of extensions", 50),
      date("last_rera_update", "Last updated on MahaRERA"),
    ],
    refine: dateOrder("original_completion", "revised_completion", "Revised completion cannot be before the original completion."),
  },
  land: {
    key: "land", table: "rera_project_details", title: "Land & ownership",
    fields: [
      text("cts_survey_no", "CTS / survey number", 200, { wide: true }),
      area("land_area_sqm", "Project land area"),
      area("approved_layout_area_sqm", "Approved layout area"),
      area("permissible_builtup_sqm", "Permissible built-up area"),
      area("sanctioned_builtup_sqm", "Sanctioned built-up area"),
      area("rg_open_space_sqm", "Recreational open space"),
      text("landowner_types", "Landowner types", 300, { hint: "e.g. Promoter, Landowner." }),
      text("boundary_east", "Boundary east", 300),
      text("boundary_west", "Boundary west", 300),
      text("boundary_north", "Boundary north", 300),
      text("boundary_south", "Boundary south", 300),
      text("conveyance_legal_entity", "Conveyance: legal entity", 300),
      text("conveyance_legal_society", "Conveyance: society", 300),
    ],
  },
  address: {
    key: "address", table: "rera_project_details", title: "Address (MahaRERA filing)",
    description: "The public page shows this address when one is on file. The map pin itself is set in Location.",
    fields: [
      text("address_line", "Address line", 600, { wide: true }),
      text("street", "Street", 300),
      text("locality", "Locality", 160),
      text("village", "Village", 160),
      text("taluka", "Taluka", 160),
      text("district", "District", 160),
      text("pincode", "Pincode", 6, PINCODE),
      { col: "latitude", label: "Latitude on the MahaRERA page", type: "decimal", min: 15.5, max: 22.1, hint: "Only as printed on the page; leave blank if absent." },
      { col: "longitude", label: "Longitude on the MahaRERA page", type: "decimal", min: 72.5, max: 80.95, hint: "Give both latitude and longitude, or neither." },
    ],
    refine: (v) => ((v.latitude == null) !== (v.longitude == null) ? { [v.latitude == null ? "latitude" : "longitude"]: "Give both latitude and longitude, or neither." } : null),
  },
  developer: {
    key: "developer", table: "developers", title: "Promoter company",
    description: "Shared by every project of this promoter: a change here shows on all of them.",
    fields: [
      text("legal_name", "Promoter legal name", 300, { required: true, wide: true }),
      text("cin_or_llpin", "CIN or LLPIN", 25, { upper: true, pattern: CIN_RE, patternMsg: "A 21-character CIN or an LLPIN like AAA-0000." }),
    ],
  },
  promoter: {
    key: "promoter", table: "rera_project_details", title: "Promoter type",
    fields: [text("promoter_type_text", "Promoter type (as on the MahaRERA page)", 80, { hint: "e.g. Company, Partnership, Individual." })],
  },
  declarations: {
    key: "declarations", table: "rera_project_details", title: "Declarations & bank",
    fields: [
      bool("litigation_declared", "Litigation declared by the promoter"),
      bool("investor_other_than_promoter", "Investor other than the promoter"),
      bool("has_financial_encumbrance", "Financial encumbrance declared"),
      text("bank_name", "Designated bank", 200),
      text("bank_ifsc", "Bank IFSC", 11, { upper: true, pattern: /^[A-Z]{4}0[A-Z0-9]{6}$/, patternMsg: "11 characters, e.g. HDFC0001234." }),
    ],
  },
} as const satisfies Record<string, GroupSpec>;

export type GroupKey = keyof typeof GROUPS;
export const GROUP_KEYS = Object.keys(GROUPS) as GroupKey[];

/* ------------------------------------------------------------------ row sections */

export type RowTable =
  | "rera_buildings" | "rera_unit_types" | "rera_parking" | "rera_promoter_persons" | "rera_professionals" | "rera_agents" | "qpr"
  | "rera_encumbrances" | "litigation";

export type RowSpec = {
  key: string; table: RowTable; title: string; singular: string; description?: string; fields: FieldSpec[];
  /** Columns joined for the row's heading. */
  titleCols: string[];
  refine?: Refine;
  /** Soft delete: the row is kept and marked (litigation → review_status 'rejected'). */
  softDelete?: boolean;
};

export const ROWS = {
  buildings: {
    key: "buildings", table: "rera_buildings", title: "Buildings / towers", singular: "building", titleCols: ["building_name", "wing"],
    fields: [
      text("building_name", "Building name", 200, { required: true }),
      text("wing", "Wing", 60),
      count("sanctioned_floors", "Sanctioned floors", 300),
      count("habitable_floors", "Habitable floors", 300),
      count("residential_units", "Residential units"),
      count("non_residential_units", "Non-residential units"),
      count("total_units", "Total units in building"),
      text("cc_issued_upto", "CC issued up to", 120),
      text("oc_status", "OC status", 120),
    ],
  },
  unitTypes: {
    key: "unitTypes", table: "rera_unit_types", title: "Unit inventory", singular: "unit type", titleCols: ["apartment_type", "building_name"],
    fields: [
      text("apartment_type", "Apartment type", 80, { required: true, hint: "As filed, e.g. 2BHK." }),
      text("building_name", "Building", 200),
      { col: "carpet_area_sqm", label: "Carpet area (sq m)", type: "decimal", max: 9_999_999, hint: "Square metres; sq ft is calculated." },
      count("total_units", "Number of units"),
      count("booked_units", "Booked units"),
    ],
    refine: (v) => (v.total_units != null && v.booked_units != null && Number(v.booked_units) > Number(v.total_units) ? { booked_units: "Booked units cannot exceed the number of units." } : null),
  },
  parking: {
    key: "parking", table: "rera_parking", title: "Parking", singular: "parking row", titleCols: ["parking_type", "building_name"],
    fields: [
      text("parking_type", "Parking type", 120, { required: true }),
      text("building_name", "Building", 200),
      count("two_wheeler", "Two-wheeler"),
      count("four_wheeler", "Four-wheeler"),
      count("total", "Total"),
      count("allotted", "Allotted"),
    ],
  },
  persons: {
    key: "persons", table: "rera_promoter_persons", title: "Directors / partners", singular: "person", titleCols: ["name", "designation"],
    fields: [
      text("name", "Full name", 300, { required: true }),
      text("designation", "Designation", 120),
      text("din", "DIN", 8, { pattern: /^\d{8}$/, patternMsg: "Eight digits." }),
    ],
  },
  professionals: {
    key: "professionals", table: "rera_professionals", title: "Professionals", singular: "professional", titleCols: ["name", "role"],
    fields: [
      { col: "role", label: "Role", type: "enum", required: true, options: ROLE_OPTIONS },
      text("name", "Name", 300, { required: true }),
      text("registration_no", "Registration number", 120),
    ],
  },
  agents: {
    key: "agents", table: "rera_agents", title: "Registered agents", singular: "agent", titleCols: ["agent_name", "agent_rera_no"],
    fields: [
      text("agent_name", "Agent name", 300, { required: true }),
      text("agent_rera_no", "Agent RERA number", 40, { upper: true }),
    ],
  },
  qpr: {
    key: "qpr", table: "qpr", title: "Quarterly progress (QPR)", singular: "quarter", titleCols: ["quarter"],
    fields: [
      text("quarter", "Quarter", 7, { required: true, upper: true, pattern: /^\d{4}-Q[1-4]$/, patternMsg: "Like 2025-Q3.", hint: "Calendar quarter, like 2025-Q3." }),
      { col: "construction_pct", label: "Construction complete (%)", type: "decimal", max: 100 },
      count("units_booked", "Units booked"),
      { col: "funds_utilised", label: "Funds utilised (₹)", type: "int", max: 9_000_000_000_000_000, hint: "Whole rupees." },
    ],
  },
  encumbrances: {
    key: "encumbrances", table: "rera_encumbrances", title: "Encumbrances", singular: "encumbrance", titleCols: ["lender", "asset_details"],
    fields: [
      text("lender", "Lender", 300),
      text("charge_holder", "Charge holder", 300),
      text("asset_details", "Asset details", 400, { wide: true }),
      { col: "secured_amount", label: "Secured amount (₹)", type: "int", max: 9_000_000_000_000_000, hint: "Whole rupees." },
      bool("available_in_cersai", "Registered with CERSAI"),
    ],
  },
  litigation: {
    key: "litigation", table: "litigation", title: "Complaints, appeals & court cases", singular: "case", titleCols: ["case_no", "forum"], softDelete: true,
    description: "Pending and rejected cases stay hidden from the public page. Removing a case marks it rejected (it can be restored).",
    fields: [
      { col: "forum", label: "Forum", type: "enum", required: true, options: FORUM_OPTIONS },
      text("case_no", "Case number", 120, { required: true }),
      text("case_type", "Case type", 160),
      { col: "review_status", label: "Review status", type: "enum", required: true, options: REVIEW_OPTIONS },
      date("filing_date", "Filing date"),
      date("order_date", "Order date"),
      date("next_date", "Next hearing date"),
      text("status", "Case status", 120),
      { col: "parties", label: "Parties", type: "textarea", max: 1000, wide: true, hint: "Shown only to the team; never on the public page." },
      { col: "summary", label: "Summary", type: "textarea", max: 600, wide: true },
      { col: "source_url", label: "Source link", type: "url", wide: true },
    ],
    refine: dateOrder("filing_date", "order_date", "Order date cannot be before the filing date."),
  },
} as const satisfies Record<string, RowSpec>;

export type RowKey = keyof typeof ROWS;
export const ROW_KEYS = Object.keys(ROWS) as RowKey[];

/* ------------------------------------------------------------------ validation */

const INT_RE = /^-?\d+$/;
const DEC_RE = /^-?\d+(\.\d+)?$/;

function validDate(s: string) {
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s && s >= "1950-01-01" && s <= "2100-12-31";
}

/** zod schema for one non-empty input (empty → NULL is handled by parseValues). */
export function fieldSchema(f: FieldSpec): z.ZodType<string | number> {
  const min = f.min ?? 0;
  switch (f.type) {
    case "int":
    case "decimal": {
      const re = f.type === "int" ? INT_RE : DEC_RE;
      const msg = f.type === "int" ? "Whole number only." : "Number only (use . for decimals).";
      const max = f.max ?? Number.MAX_SAFE_INTEGER;
      return z.string()
        .transform((s) => s.replace(/[,\s]/g, ""))
        .pipe(z.string().regex(re, msg))
        .transform(Number)
        .pipe(z.number().min(min, `Must be at least ${min}.`).max(max, `Must be at most ${max.toLocaleString("en-IN")}.`));
    }
    case "date":
      return z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2027-12-31.").refine(validDate, "Not a valid date (1950–2100).");
    case "bool":
      return z.enum(["1", "0"], { error: "Choose Yes, No or Not stated." }).transform((v) => (v === "1" ? 1 : 0));
    case "enum": {
      const values = (f.options ?? []).map(([v]) => v);
      return z.string().refine((v) => values.includes(v), "Choose one of the listed options.");
    }
    case "url":
      return z.string().max(1000, "At most 1000 characters.").regex(/^https?:\/\/\S+$/i, "Enter a full link starting with http:// or https://.");
    default: {
      const max = f.max ?? 300;
      let s = z.string().max(max, `At most ${max} characters.`);
      if (f.pattern) s = s.regex(f.pattern, f.patternMsg ?? "Invalid format.");
      return s;
    }
  }
}

/**
 * Validates typed form values for `fields` (zod per field + the section's cross-field rule).
 * Empty input → NULL; required + empty → error. Unknown keys are ignored (only spec'd columns are ever written).
 */
export function parseValues(fields: readonly FieldSpec[], raw: Record<string, unknown>, refine?: Refine): { ok: true; values: Values } | { ok: false; errors: FieldErrors } {
  const values: Values = {};
  const errors: FieldErrors = {};
  for (const f of fields) {
    const r = raw[f.col];
    let s = f.type === "textarea" ? String(r ?? "").trim() : String(r ?? "").trim().replace(/\s+/g, " ");
    if (f.upper) s = s.toUpperCase();
    if (s === "") {
      if (f.required) errors[f.col] = "Required.";
      values[f.col] = null;
      continue;
    }
    const p = fieldSchema(f).safeParse(s);
    if (p.success) values[f.col] = p.data;
    else errors[f.col] = p.error.issues[0]?.message ?? "Invalid value.";
  }
  if (!Object.keys(errors).length && refine) Object.assign(errors, refine(values) ?? {});
  return Object.keys(errors).length ? { ok: false, errors } : { ok: true, values };
}

/** Comparable form of a DB or parsed value for a field (DECIMAL "20.90" = 20.9, DATETIME → date, bool → 0/1). */
export function normValue(f: Pick<FieldSpec, "type">, v: unknown): Value {
  if (v == null || v === "") return null;
  if (f.type === "int" || f.type === "decimal" || f.type === "bool") {
    const n = Number(v);
    return Number.isFinite(n) ? Math.round(n * 1e7) / 1e7 : null;
  }
  if (f.type === "date") return String(v).slice(0, 10);
  return String(v).trim();
}

export type Change = { col: string; before: Value; after: Value };

/** Columns whose value changes from `before` (DB row) to `after` (parsed input). */
export function diffValues(fields: readonly FieldSpec[], before: Record<string, unknown> | null | undefined, after: Values): Change[] {
  const out: Change[] = [];
  for (const f of fields) {
    if (!(f.col in after)) continue;
    const a = normValue(f, before?.[f.col]), b = normValue(f, after[f.col]);
    if (a !== b) out.push({ col: f.col, before: a, after: b });
  }
  return out;
}

/** Form default (string) for a DB value. */
export function toInput(f: FieldSpec, v: unknown): string {
  const n = normValue(f, v);
  return n == null ? "" : f.type === "bool" ? (Number(n) ? "1" : "0") : String(n);
}

/** Human-readable value for the admin lists. */
export function display(f: FieldSpec, v: unknown): string | null {
  const n = normValue(f, v);
  if (n == null) return null;
  if (f.type === "bool") return Number(n) ? "Yes" : "No";
  if (f.type === "enum") return f.options?.find(([o]) => o === n)?.[1] ?? String(n);
  if (f.type === "int" || f.type === "decimal") return Number(n).toLocaleString("en-IN", { maximumFractionDigits: 2 });
  return String(n);
}

/* ------------------------------------------------------------------ action envelopes */

export const RERA_RE = /^(P\d{11}|P[RMCP]\d{13})$/;

export const metaSchema = z.object({
  projectId: z.coerce.number().int().positive(),
  reraId: z.string().trim().toUpperCase().regex(RERA_RE, "Not a MahaRERA registration number."),
  sourceNote: z.string().trim().min(5, "Add a source / evidence note (at least 5 characters).").max(1000, "At most 1000 characters."),
  verified: z.boolean(),
});
export type EditMeta = z.infer<typeof metaSchema>;

export const groupKeySchema = z.enum(GROUP_KEYS as [GroupKey, ...GroupKey[]]);
export const rowKeySchema = z.enum(ROW_KEYS as [RowKey, ...RowKey[]]);
export const rowIdSchema = z.coerce.number().int().positive();
export const reviewSchema = z.object({
  kind: z.enum(["litigation", "finding"]),
  id: z.coerce.number().int().positive(),
  status: z.enum(["pending", "accepted", "rejected"]),
});

/** Field name of a spec'd input in the form (prefix avoids clashes with the envelope fields). */
export const inputName = (col: string) => `f_${col}`;

/** FormData → { col: raw string } for the spec's fields. */
export function rawFromForm(fields: readonly FieldSpec[], form: { get(name: string): unknown }): Record<string, unknown> {
  return Object.fromEntries(fields.map((f) => [f.col, form.get(inputName(f.col)) ?? ""]));
}
