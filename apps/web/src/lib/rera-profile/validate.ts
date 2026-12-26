/**
 * Pure validation + normalisation for MahaRERA profile capture (Agent A). No I/O; unit-tested.
 * Errors block the save; warnings are saved alongside and shown to the editor (spec Phase 6 rules).
 */

export const SQM_TO_SQFT = 10.7639;
export const RERA_ID_RE = /^P5\d{10}$/;

/** Maharashtra bounding box (same limits as the rera_project_details CHECK constraint). */
export const MAHARASHTRA_BBOX = { latMin: 15.5, latMax: 22.1, lngMin: 72.5, lngMax: 80.95 } as const;

export type Issues = { errors: string[]; warnings: string[] };
const issues = (): Issues => ({ errors: [], warnings: [] });

export function normalizeReraId(raw: string): string | null {
  const v = String(raw ?? "").trim().toUpperCase();
  return RERA_ID_RE.test(v) ? v : null;
}

export function sqmToSqft(sqm: number | null | undefined): number | null {
  if (sqm == null || !Number.isFinite(Number(sqm))) return null;
  return Math.round(Number(sqm) * SQM_TO_SQFT * 100) / 100;
}

export function isInMaharashtra(lat: number, lng: number): boolean {
  const b = MAHARASHTRA_BBOX;
  return Number.isFinite(lat) && Number.isFinite(lng) && lat >= b.latMin && lat <= b.latMax && lng >= b.lngMin && lng <= b.lngMax;
}

/* ---------- Section shapes (DB column names) ---------- */
export type DetailsInput = {
  planning_authority?: string | null;
  land_area_sqm?: number | null;
  approved_layout_area_sqm?: number | null;
  permissible_builtup_sqm?: number | null;
  sanctioned_builtup_sqm?: number | null;
  rg_open_space_sqm?: number | null;
  address_line?: string | null;
  village?: string | null;
  cts_survey_no?: string | null;
  boundary_east?: string | null;
  boundary_west?: string | null;
  boundary_north?: string | null;
  boundary_south?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  extension_count?: number | null;
  litigation_declared?: boolean | null;
  investor_other_than_promoter?: boolean | null;
  bank_name?: string | null;
  bank_ifsc?: string | null;
  has_financial_encumbrance?: boolean | null;
  last_rera_update?: string | null;   // YYYY-MM-DD or YYYY-MM-DD HH:MM:SS
  original_completion?: string | null; // YYYY-MM-DD
  revised_completion?: string | null;  // YYYY-MM-DD
};
export const DETAIL_FIELDS = [
  "planning_authority", "land_area_sqm", "approved_layout_area_sqm", "permissible_builtup_sqm", "sanctioned_builtup_sqm", "rg_open_space_sqm",
  "address_line", "village", "cts_survey_no", "boundary_east", "boundary_west", "boundary_north", "boundary_south", "latitude", "longitude",
  "extension_count", "litigation_declared", "investor_other_than_promoter", "bank_name", "bank_ifsc", "has_financial_encumbrance",
  "last_rera_update", "original_completion", "revised_completion",
] as const satisfies readonly (keyof DetailsInput)[];
export type DetailField = (typeof DETAIL_FIELDS)[number];

export type BuildingInput = {
  id?: number | null;
  building_name: string;
  wing?: string | null;
  sanctioned_floors?: number | null;
  habitable_floors?: number | null;
  residential_units?: number | null;
  non_residential_units?: number | null;
  total_units?: number | null;
  cc_issued_upto?: string | null;
  oc_status?: string | null;
};
export type UnitTypeInput = {
  id?: number | null;
  building_name?: string | null;
  apartment_type: string;
  carpet_area_sqm?: number | null;
  total_units?: number | null;
  booked_units?: number | null;
};
export type ParkingInput = {
  id?: number | null;
  building_name?: string | null;
  parking_type: string;
  two_wheeler?: number | null;
  four_wheeler?: number | null;
  total?: number | null;
  allotted?: number | null;
};
export const PROFESSIONAL_ROLES = ["architect", "engineer", "chartered_accountant", "contractor", "other"] as const;
export type ProfessionalInput = { id?: number | null; role: (typeof PROFESSIONAL_ROLES)[number]; name: string; registration_no?: string | null };
export type AgentInput = { id?: number | null; agent_name: string; agent_rera_no?: string | null };

/* ---------- Helpers ---------- */
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DATETIME_RE = /^\d{4}-\d{2}-\d{2}( \d{2}:\d{2}(:\d{2})?)?$/;

function validDate(s: string): boolean {
  if (!DATE_RE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

function nonNegInt(v: unknown, label: string, out: Issues, max = 1_000_000) {
  if (v == null) return;
  if (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v > max) out.errors.push(`${label} must be a whole number between 0 and ${max.toLocaleString("en-IN")}.`);
}
function nonNegNum(v: unknown, label: string, out: Issues, max = 10_000_000) {
  if (v == null) return;
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > max) out.errors.push(`${label} must be a number between 0 and ${max.toLocaleString("en-IN")}.`);
}
function maxLen(v: unknown, label: string, n: number, out: Issues) {
  if (v != null && String(v).length > n) out.errors.push(`${label} is too long (max ${n} characters).`);
}

const NON_RESIDENTIAL = /\b(shop|office|commercial|retail|showroom|godown|warehouse|industrial|gala|restaurant|hotel|clinic|amenity|club)\b/i;
const RESIDENTIAL = /\b(\d+(\.\d)?\s*bhk|\d\s*rk|rk|flat|apartment|residential|studio|duplex|penthouse|row\s*house|villa|bungalow)\b/i;

/** Residential if the label says so; unclassified labels count as residential only in a residential registration. */
export function isResidentialType(apartmentType: string, projectType?: string | null): boolean {
  if (NON_RESIDENTIAL.test(apartmentType)) return false;
  if (RESIDENTIAL.test(apartmentType)) return true;
  return projectType === "residential";
}

/* ---------- Validators ---------- */
export function validateDetails(d: DetailsInput): Issues {
  const out = issues();
  for (const f of ["land_area_sqm", "approved_layout_area_sqm", "permissible_builtup_sqm", "sanctioned_builtup_sqm", "rg_open_space_sqm"] as const) {
    nonNegNum(d[f], f.replace(/_sqm$/, "").replace(/_/g, " ") + " (sq m)", out, 99_999_999);
  }
  const hasLat = d.latitude != null, hasLng = d.longitude != null;
  if (hasLat !== hasLng) out.errors.push("Enter both latitude and longitude, or neither.");
  if (hasLat && hasLng && !isInMaharashtra(Number(d.latitude), Number(d.longitude))) {
    out.errors.push(`Coordinates ${d.latitude}, ${d.longitude} are outside Maharashtra (lat ${MAHARASHTRA_BBOX.latMin}–${MAHARASHTRA_BBOX.latMax}, long ${MAHARASHTRA_BBOX.lngMin}–${MAHARASHTRA_BBOX.lngMax}). Check that latitude and longitude are not swapped.`);
  }
  nonNegInt(d.extension_count, "Extension count", out, 50);
  for (const f of ["original_completion", "revised_completion"] as const) {
    const v = d[f];
    if (v != null && !validDate(v)) out.errors.push(`${f.replace(/_/g, " ")} must be a valid date (YYYY-MM-DD).`);
  }
  if (d.last_rera_update != null && !DATETIME_RE.test(d.last_rera_update)) out.errors.push("Last RERA update must be a date (YYYY-MM-DD).");
  if (d.original_completion && d.revised_completion && validDate(d.original_completion) && validDate(d.revised_completion) && d.revised_completion < d.original_completion) {
    out.errors.push(`Revised completion (${d.revised_completion}) is before the original completion (${d.original_completion}).`);
  }
  if (d.bank_ifsc != null && !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(d.bank_ifsc)) out.errors.push("IFSC must look like ABCD0123456.");
  if (d.permissible_builtup_sqm != null && d.sanctioned_builtup_sqm != null && d.sanctioned_builtup_sqm > d.permissible_builtup_sqm) {
    out.warnings.push("Sanctioned built-up area is larger than the permissible built-up area. Check the page.");
  }
  for (const [f, n] of [["planning_authority", 200], ["address_line", 600], ["village", 160], ["cts_survey_no", 200], ["boundary_east", 300], ["boundary_west", 300],
    ["boundary_north", 300], ["boundary_south", 300], ["bank_name", 200]] as const) maxLen(d[f], f.replace(/_/g, " "), n, out);
  return out;
}

export function validateBuildings(rows: BuildingInput[]): Issues {
  const out = issues();
  const seen = new Set<string>();
  rows.forEach((b, i) => {
    const at = `Building row ${i + 1}`;
    if (!b.building_name?.trim()) out.errors.push(`${at}: building name is required.`);
    maxLen(b.building_name, `${at} name`, 200, out);
    maxLen(b.wing, `${at} wing`, 60, out);
    const key = `${(b.building_name ?? "").trim().toLowerCase()}|${(b.wing ?? "").trim().toLowerCase()}`;
    if (seen.has(key)) out.errors.push(`${at}: duplicate building/wing "${b.building_name}${b.wing ? ` ${b.wing}` : ""}".`);
    seen.add(key);
    for (const f of ["sanctioned_floors", "habitable_floors"] as const) nonNegInt(b[f], `${at} ${f.replace(/_/g, " ")}`, out, 300);
    for (const f of ["residential_units", "non_residential_units", "total_units"] as const) nonNegInt(b[f], `${at} ${f.replace(/_/g, " ")}`, out);
    if (b.habitable_floors != null && b.sanctioned_floors != null && b.habitable_floors > b.sanctioned_floors) {
      out.warnings.push(`${at}: habitable floors (${b.habitable_floors}) exceed sanctioned floors (${b.sanctioned_floors}).`);
    }
    if (b.residential_units != null && b.non_residential_units != null && b.total_units != null && b.residential_units + b.non_residential_units !== b.total_units) {
      out.warnings.push(`${at}: residential ${b.residential_units} + non-residential ${b.non_residential_units} ≠ total ${b.total_units}.`);
    }
  });
  return out;
}

export function validateUnitTypes(rows: UnitTypeInput[], projectType?: string | null): Issues {
  const out = issues();
  rows.forEach((u, i) => {
    const at = `Unit type row ${i + 1}${u.apartment_type ? ` (${u.apartment_type})` : ""}`;
    if (!u.apartment_type?.trim()) out.errors.push(`Unit type row ${i + 1}: apartment type is required.`);
    maxLen(u.apartment_type, `${at} apartment type`, 80, out);
    nonNegNum(u.carpet_area_sqm, `${at} carpet area (sq m)`, out, 9_999_999);
    nonNegInt(u.total_units, `${at} total units`, out);
    nonNegInt(u.booked_units, `${at} booked units`, out);
    if (u.total_units != null && u.booked_units != null && u.booked_units > u.total_units) {
      out.errors.push(`${at}: booked units (${u.booked_units}) exceed total units (${u.total_units}).`);
    }
    if (u.carpet_area_sqm != null && u.apartment_type && isResidentialType(u.apartment_type, projectType) && (u.carpet_area_sqm < 10 || u.carpet_area_sqm > 500)) {
      out.warnings.push(`${at}: carpet area ${u.carpet_area_sqm} sq m is outside the usual 10–500 sq m for a residential unit. Check sq m vs sq ft.`);
    }
  });
  return out;
}

export function validateParking(rows: ParkingInput[]): Issues {
  const out = issues();
  rows.forEach((p, i) => {
    const at = `Parking row ${i + 1}`;
    if (!p.parking_type?.trim()) out.errors.push(`${at}: parking type is required.`);
    maxLen(p.parking_type, `${at} type`, 120, out);
    for (const f of ["two_wheeler", "four_wheeler", "total", "allotted"] as const) nonNegInt(p[f], `${at} ${f.replace(/_/g, " ")}`, out);
    const parts = (p.two_wheeler ?? 0) + (p.four_wheeler ?? 0);
    if (p.total != null && (p.two_wheeler != null || p.four_wheeler != null) && parts > p.total) {
      out.warnings.push(`${at}: two-wheeler + four-wheeler (${parts}) exceed the total (${p.total}).`);
    }
    if (p.total != null && p.allotted != null && p.allotted > p.total) out.errors.push(`${at}: allotted (${p.allotted}) exceeds total (${p.total}).`);
  });
  return out;
}

export function validateProfessionals(rows: ProfessionalInput[]): Issues {
  const out = issues();
  rows.forEach((p, i) => {
    if (!PROFESSIONAL_ROLES.includes(p.role)) out.errors.push(`Professional row ${i + 1}: unknown role.`);
    if (!p.name?.trim()) out.errors.push(`Professional row ${i + 1}: name is required.`);
    maxLen(p.name, `Professional row ${i + 1} name`, 300, out);
    maxLen(p.registration_no, `Professional row ${i + 1} registration no.`, 120, out);
  });
  return out;
}

export function validateAgents(rows: AgentInput[]): Issues {
  const out = issues();
  rows.forEach((a, i) => {
    if (!a.agent_name?.trim()) out.errors.push(`Agent row ${i + 1}: name is required.`);
    maxLen(a.agent_name, `Agent row ${i + 1} name`, 300, out);
    if (a.agent_rera_no != null && !/^A5\d{10}$/i.test(a.agent_rera_no.trim())) {
      out.warnings.push(`Agent row ${i + 1}: "${a.agent_rera_no}" does not look like a MahaRERA agent number (A5 + 10 digits).`);
    }
  });
  return out;
}

/** Cross-section consistency (spec Phase 6 rule 1). Warnings only: pages are often partially filled. */
export function crossCheck(buildings: BuildingInput[], units: UnitTypeInput[], registryTotal: number | null): string[] {
  const w: string[] = [];
  const bTotal = buildings.every((b) => b.total_units != null) && buildings.length ? buildings.reduce((s, b) => s + (b.total_units ?? 0), 0) : null;
  const uTotal = units.length && units.every((u) => u.total_units != null) ? units.reduce((s, u) => s + (u.total_units ?? 0), 0) : null;
  if (bTotal != null && uTotal != null && bTotal !== uTotal) w.push(`Unit-type totals (${uTotal}) ≠ building totals (${bTotal}).`);
  if (bTotal != null && registryTotal != null && bTotal !== registryTotal) w.push(`Building totals (${bTotal}) ≠ registry snapshot total units (${registryTotal}). MahaRERA page value wins; logged as a conflict.`);
  return w;
}

/** Merge issue lists. */
export function merge(...all: Issues[]): Issues {
  return { errors: all.flatMap((i) => i.errors), warnings: all.flatMap((i) => i.warnings) };
}

/** IST ISO-8601 timestamp (spec rule 3: fetched_at in IST). DB columns stay UTC; this is for hand-off records and display. */
export function toIstIso(d: Date = new Date()): string {
  const ist = new Date(d.getTime() + 5.5 * 3600_000);
  return `${ist.toISOString().slice(0, 19)}+05:30`;
}

/** UTC 'YYYY-MM-DD HH:MM:SS' (as stored by the DB) → IST display string. */
export function utcSqlToIst(s: string | null | undefined): string | null {
  if (!s) return null;
  const d = new Date(`${s.replace(" ", "T")}Z`);
  return Number.isNaN(d.getTime()) ? null : toIstIso(d);
}
