/**
 * Phase 6 validation rules (spec: prompt/rera_enrichment_multi_agent_prompt.md, "PHASE 6 — QA and Reconciliation").
 * Pure functions: no I/O. Each rule returns zero or more issues `{ rule, severity, message, fields }`.
 * A rule that cannot be evaluated (inputs missing) returns no issue and is not listed in `evaluated`.
 */

export type Severity = "error" | "warning" | "info";

export type RuleId =
  | "unit_totals_match"
  | "booked_le_total"
  | "completion_order"
  | "carpet_area_range"
  | "coords_in_maharashtra"
  | "completed_has_oc";

export type Issue = { rule: RuleId; severity: Severity; message: string; fields: string[] };

export type RuleBuilding = {
  name: string;
  totalUnits: number | null;
  residentialUnits: number | null;
  nonResidentialUnits: number | null;
  ocStatus: string | null;
};

export type RuleUnitType = {
  buildingName: string | null;
  apartmentType: string;
  carpetAreaSqm: number | null;
  totalUnits: number | null;
  bookedUnits: number | null;
};

export type RuleInput = {
  reraId: string;
  /** Registry status (rera_registrations.status), e.g. "completed". */
  status: string | null;
  /** residential | commercial | mixed | plotted | others | null */
  projectType: string | null;
  projectTotalUnits: number | null;
  originalCompletion: string | null;
  revisedCompletion: string | null;
  buildings: RuleBuilding[];
  unitTypes: RuleUnitType[];
  /** Coordinates as filed (rera_project_details) or the project's located point; both are checked when given. */
  coordinates: Array<{ lat: number; lng: number; field: string }>;
  documentCategories: string[];
};

/**
 * Maharashtra bounding box (state extent ≈ 15.60–22.03 N, 72.64–80.89 E, padded by ~0.1°).
 * A box, not the state polygon: it catches swapped lat/long, zeroes and out-of-state pins, not border cases.
 */
export const MAHARASHTRA_BBOX = { minLat: 15.5, maxLat: 22.1, minLng: 72.5, maxLng: 80.95 } as const;

export const RESIDENTIAL_CARPET_SQM = { min: 10, max: 500 } as const;

const NON_RESIDENTIAL_UNIT = /\b(shops?|office|offices|commercial|retail|showroom|godown|warehouse|industrial|garage|parking|amenity|club\s*house|hall|restaurant|hotel|kiosk|bank|clinic|plot)\b/i;

/**
 * True unless the apartment-type label names a non-dwelling unit (shop, office, garage …). MahaRERA labels
 * vary ("1BHK", "2 BHK", "Type A", "Flat"), so anything not explicitly non-residential counts as a dwelling.
 */
export function isResidentialUnitType(label: string): boolean {
  return !NON_RESIDENTIAL_UNIT.test(label);
}

function n(v: number | null | undefined): v is number {
  return v != null && Number.isFinite(v);
}

function buildingTotal(b: RuleBuilding): number | null {
  if (n(b.totalUnits)) return b.totalUnits;
  if (n(b.residentialUnits) || n(b.nonResidentialUnits)) return (b.residentialUnits ?? 0) + (b.nonResidentialUnits ?? 0);
  return null;
}

/** Sum unit_type totals = sum building totals = project total (registry). */
export function ruleUnitTotals(i: RuleInput): Issue[] | null {
  const out: Issue[] = [];
  const bTotals = i.buildings.map(buildingTotal);
  const bSum = i.buildings.length && bTotals.every(n) ? (bTotals as number[]).reduce((a, b) => a + b, 0) : null;
  const resSum = i.buildings.length && i.buildings.every((b) => n(b.residentialUnits)) ? i.buildings.reduce((a, b) => a + (b.residentialUnits ?? 0), 0) : null;
  const uSum = i.unitTypes.length && i.unitTypes.every((u) => n(u.totalUnits)) ? i.unitTypes.reduce((a, u) => a + (u.totalUnits ?? 0), 0) : null;
  const pTotal = n(i.projectTotalUnits) ? i.projectTotalUnits : null;
  let evaluated = false;

  if (bSum != null && pTotal != null) {
    evaluated = true;
    if (bSum !== pTotal) {
      out.push({ rule: "unit_totals_match", severity: "error", message: `Building totals add up to ${bSum} units but the registry project total is ${pTotal}.`, fields: ["rera_buildings.total_units", "rera_registrations.total_units"] });
    }
  }
  if (uSum != null && bSum != null) {
    evaluated = true;
    if (uSum !== bSum) {
      if (resSum != null && uSum === resSum) {
        out.push({ rule: "unit_totals_match", severity: "warning", message: `Unit types add up to ${uSum}, which matches residential units only; ${bSum - resSum} non-residential unit(s) have no unit-type row.`, fields: ["rera_unit_types.total_units", "rera_buildings.non_residential_units"] });
      } else {
        out.push({ rule: "unit_totals_match", severity: "error", message: `Unit types add up to ${uSum} units but buildings add up to ${bSum}.`, fields: ["rera_unit_types.total_units", "rera_buildings.total_units"] });
      }
    }
  } else if (uSum != null && pTotal != null) {
    evaluated = true;
    if (uSum !== pTotal) {
      out.push({ rule: "unit_totals_match", severity: "error", message: `Unit types add up to ${uSum} units but the registry project total is ${pTotal}.`, fields: ["rera_unit_types.total_units", "rera_registrations.total_units"] });
    }
  }
  // Per building, where unit types name their building.
  if (i.buildings.length > 1 && i.unitTypes.length && i.unitTypes.every((u) => u.buildingName && n(u.totalUnits))) {
    for (const b of i.buildings) {
      const t = buildingTotal(b);
      if (t == null) continue;
      const rows = i.unitTypes.filter((u) => u.buildingName === b.name);
      if (!rows.length) continue;
      const s = rows.reduce((a, u) => a + (u.totalUnits ?? 0), 0);
      if (s !== t && s !== b.residentialUnits) {
        out.push({ rule: "unit_totals_match", severity: "error", message: `Building "${b.name}": unit types add up to ${s} units but the building lists ${t}.`, fields: ["rera_unit_types.total_units", "rera_buildings.total_units"] });
      }
    }
  }
  return evaluated ? out : null;
}

/** booked ≤ total, and neither is negative. */
export function ruleBookedLeTotal(i: RuleInput): Issue[] | null {
  const rows = i.unitTypes.filter((u) => n(u.bookedUnits) || n(u.totalUnits));
  if (!rows.length) return null;
  const out: Issue[] = [];
  for (const u of rows) {
    const where = `${u.apartmentType}${u.buildingName ? ` (${u.buildingName})` : ""}`;
    if ((n(u.bookedUnits) && u.bookedUnits < 0) || (n(u.totalUnits) && u.totalUnits < 0)) {
      out.push({ rule: "booked_le_total", severity: "error", message: `${where}: negative unit count.`, fields: ["rera_unit_types.booked_units", "rera_unit_types.total_units"] });
    } else if (n(u.bookedUnits) && n(u.totalUnits) && u.bookedUnits > u.totalUnits) {
      out.push({ rule: "booked_le_total", severity: "error", message: `${where}: ${u.bookedUnits} booked exceeds ${u.totalUnits} total.`, fields: ["rera_unit_types.booked_units", "rera_unit_types.total_units"] });
    }
  }
  return out;
}

/** Revised completion date ≥ original completion date. */
export function ruleCompletionOrder(i: RuleInput): Issue[] | null {
  const a = i.originalCompletion?.slice(0, 10);
  const b = i.revisedCompletion?.slice(0, 10);
  if (!a || !b || !/^\d{4}-\d{2}-\d{2}$/.test(a) || !/^\d{4}-\d{2}-\d{2}$/.test(b)) return null;
  return b < a
    ? [{ rule: "completion_order", severity: "error", message: `Revised completion ${b} is earlier than the original ${a}.`, fields: ["rera_registrations.proposed_completion", "rera_registrations.original_completion"] }]
    : [];
}

/** Residential carpet area within 10–500 sqm. Applies to residential/mixed projects and dwelling-type rows only. */
export function ruleCarpetArea(i: RuleInput): Issue[] | null {
  if (i.projectType && !["residential", "mixed"].includes(i.projectType)) return null;
  const rows = i.unitTypes.filter((u) => n(u.carpetAreaSqm) && isResidentialUnitType(u.apartmentType));
  if (!rows.length) return null;
  const out: Issue[] = [];
  for (const u of rows) {
    const a = u.carpetAreaSqm as number;
    if (a < RESIDENTIAL_CARPET_SQM.min || a > RESIDENTIAL_CARPET_SQM.max) {
      out.push({
        rule: "carpet_area_range", severity: "warning",
        message: `${u.apartmentType}${u.buildingName ? ` (${u.buildingName})` : ""}: carpet area ${a} sqm is outside ${RESIDENTIAL_CARPET_SQM.min}–${RESIDENTIAL_CARPET_SQM.max} sqm.`,
        fields: ["rera_unit_types.carpet_area_sqm"],
      });
    }
  }
  return out;
}

export function inMaharashtra(lat: number, lng: number): boolean {
  const b = MAHARASHTRA_BBOX;
  return lat >= b.minLat && lat <= b.maxLat && lng >= b.minLng && lng <= b.maxLng;
}

/** Lat/long inside Maharashtra. */
export function ruleCoords(i: RuleInput): Issue[] | null {
  const pts = i.coordinates.filter((c) => n(c.lat) && n(c.lng));
  if (!pts.length) return null;
  const out: Issue[] = [];
  for (const c of pts) {
    if (!inMaharashtra(c.lat, c.lng)) {
      const swapped = inMaharashtra(c.lng, c.lat);
      out.push({
        rule: "coords_in_maharashtra", severity: "error",
        message: `${c.lat}, ${c.lng} is outside Maharashtra${swapped ? " (latitude and longitude look swapped)" : ""}.`,
        fields: [c.field],
      });
    }
  }
  return out;
}

const OC_YES = /\b(issued|obtained|received|granted|yes|full|partial|part)\b/i;
const OC_NO = /\b(not|no|pending|applied|awaited|nil|n\/a)\b/i;

/** A building OC status that says an OC was issued (full or part). */
export function ocIssued(status: string | null | undefined): boolean {
  if (!status) return false;
  return OC_YES.test(status) && !OC_NO.test(status);
}

/** A project marked Completed has an OC document or an OC flag on a building. */
export function ruleCompletedHasOc(i: RuleInput): Issue[] | null {
  if (i.status !== "completed") return null;
  const hasDoc = i.documentCategories.includes("oc");
  const hasFlag = i.buildings.some((b) => ocIssued(b.ocStatus));
  return hasDoc || hasFlag
    ? []
    : [{ rule: "completed_has_oc", severity: "warning", message: "Marked Completed but no occupancy certificate (OC) document or OC status is recorded.", fields: ["rera_documents.doc_category", "rera_buildings.oc_status"] }];
}

const RULES: Array<[RuleId, (i: RuleInput) => Issue[] | null]> = [
  ["unit_totals_match", ruleUnitTotals],
  ["booked_le_total", ruleBookedLeTotal],
  ["completion_order", ruleCompletionOrder],
  ["carpet_area_range", ruleCarpetArea],
  ["coords_in_maharashtra", ruleCoords],
  ["completed_has_oc", ruleCompletedHasOc],
];

export const RULE_LABEL: Record<RuleId, string> = {
  unit_totals_match: "Unit-type, building and project totals agree",
  booked_le_total: "Booked units do not exceed total units",
  completion_order: "Revised completion is not before the original",
  carpet_area_range: "Residential carpet area within 10–500 sqm",
  coords_in_maharashtra: "Coordinates inside Maharashtra",
  completed_has_oc: "Completed project has an OC document or OC status",
};

/** Runs every rule. `evaluated` lists rules that had enough data to be checked (pass or fail). */
export function validate(i: RuleInput): { issues: Issue[]; evaluated: RuleId[] } {
  const issues: Issue[] = [];
  const evaluated: RuleId[] = [];
  for (const [id, fn] of RULES) {
    const r = fn(i);
    if (r == null) continue;
    evaluated.push(id);
    issues.push(...r);
  }
  return { issues, evaluated };
}
