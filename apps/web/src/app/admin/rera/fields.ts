/**
 * Field configuration shared by the capture forms (client) and the server actions (parsing).
 * Labels follow the wording of the MahaRERA project page so editors can copy field by field.
 */

export type FieldType = "text" | "int" | "dec" | "bool" | "date" | "select";
export type FieldDef = { name: string; label: string; type: FieldType; hint?: string; options?: readonly (readonly [string, string])[]; wide?: boolean; required?: boolean };

export const DETAIL_GROUPS: { title: string; fields: FieldDef[] }[] = [
  {
    title: "Land and area",
    fields: [
      { name: "land_area_sqm", label: "Land area (sq m)", type: "dec", hint: "Total land area of the project as on the page." },
      { name: "approved_layout_area_sqm", label: "Approved layout area (sq m)", type: "dec" },
      { name: "permissible_builtup_sqm", label: "Permissible built-up area (sq m)", type: "dec" },
      { name: "sanctioned_builtup_sqm", label: "Sanctioned built-up area (sq m)", type: "dec" },
      { name: "rg_open_space_sqm", label: "Recreational open space (sq m)", type: "dec" },
      { name: "planning_authority", label: "Planning authority", type: "text" },
    ],
  },
  {
    title: "Address and boundaries",
    fields: [
      { name: "address_line", label: "Project address", type: "text", wide: true },
      { name: "village", label: "Village", type: "text" },
      { name: "cts_survey_no", label: "CTS / survey no.", type: "text" },
      { name: "boundary_east", label: "Boundary east", type: "text" },
      { name: "boundary_west", label: "Boundary west", type: "text" },
      { name: "boundary_north", label: "Boundary north", type: "text" },
      { name: "boundary_south", label: "Boundary south", type: "text" },
      { name: "latitude", label: "Latitude", type: "dec", hint: "Decimal degrees, e.g. 19.1602527. Goes to Location review; the map pin is not changed directly." },
      { name: "longitude", label: "Longitude", type: "dec", hint: "Decimal degrees, e.g. 72.8400458." },
    ],
  },
  {
    title: "Dates, litigation and finance",
    fields: [
      { name: "original_completion", label: "Original proposed completion", type: "date" },
      { name: "revised_completion", label: "Revised proposed completion", type: "date", hint: "Must be on or after the original date." },
      { name: "extension_count", label: "Number of extensions", type: "int" },
      { name: "last_rera_update", label: "Last updated on MahaRERA", type: "date", hint: "Used for incremental refreshes." },
      { name: "litigation_declared", label: "Litigation declared by promoter", type: "bool" },
      { name: "investor_other_than_promoter", label: "Investor other than promoter", type: "bool" },
      { name: "has_financial_encumbrance", label: "Financial encumbrance", type: "bool" },
      { name: "bank_name", label: "Designated bank", type: "text" },
      { name: "bank_ifsc", label: "Bank IFSC", type: "text", hint: "e.g. HDFC0001234" },
    ],
  },
];
export const DETAIL_DEFS: FieldDef[] = DETAIL_GROUPS.flatMap((g) => g.fields);

export const ROW_SECTIONS_CONFIG = {
  buildings: {
    title: "Buildings",
    description: "One row per building / wing, from the building details view.",
    columns: [
      { name: "building_name", label: "Building name", type: "text", required: true },
      { name: "wing", label: "Wing", type: "text" },
      { name: "sanctioned_floors", label: "Sanctioned floors", type: "int" },
      { name: "habitable_floors", label: "Habitable floors", type: "int" },
      { name: "residential_units", label: "Residential units", type: "int" },
      { name: "non_residential_units", label: "Non-residential units", type: "int" },
      { name: "total_units", label: "Total units", type: "int" },
      { name: "cc_issued_upto", label: "CC issued up to", type: "text" },
      { name: "oc_status", label: "OC status", type: "text" },
    ],
  },
  unitTypes: {
    title: "Unit types",
    description: "Apartment summary per building: type, carpet area in sq m (sq ft is calculated), total and booked.",
    columns: [
      { name: "building_name", label: "Building", type: "text" },
      { name: "apartment_type", label: "Apartment type", type: "text", required: true },
      { name: "carpet_area_sqm", label: "Carpet area (sq m)", type: "dec" },
      { name: "total_units", label: "Total", type: "int" },
      { name: "booked_units", label: "Booked", type: "int" },
    ],
  },
  parking: {
    title: "Parking",
    description: "Parking details per building.",
    columns: [
      { name: "building_name", label: "Building", type: "text" },
      { name: "parking_type", label: "Parking type", type: "text", required: true },
      { name: "two_wheeler", label: "Two-wheeler", type: "int" },
      { name: "four_wheeler", label: "Four-wheeler", type: "int" },
      { name: "total", label: "Total", type: "int" },
      { name: "allotted", label: "Allotted", type: "int" },
    ],
  },
  professionals: {
    title: "Professionals",
    description: "Architect, engineer, chartered accountant and contractors listed on the page.",
    columns: [
      { name: "role", label: "Role", type: "select", required: true, options: [["architect", "Architect"], ["engineer", "Engineer"], ["chartered_accountant", "Chartered accountant"], ["contractor", "Contractor"], ["other", "Other"]] },
      { name: "name", label: "Name", type: "text", required: true },
      { name: "registration_no", label: "Registration no.", type: "text" },
    ],
  },
  agents: {
    title: "Agents",
    description: "Registered real estate agents listed for the project.",
    columns: [
      { name: "agent_name", label: "Agent name", type: "text", required: true },
      { name: "agent_rera_no", label: "Agent RERA no.", type: "text", hint: "A5 + 10 digits" },
    ],
  },
} as const satisfies Record<string, { title: string; description: string; columns: readonly FieldDef[] }>;
export type RowSectionKey = keyof typeof ROW_SECTIONS_CONFIG;

export const CONFIDENCE_OPTIONS = [
  ["0.9", "Read directly from the official MahaRERA page"],
  ["0.7", "Partly legible or unsure; needs a second check"],
] as const;

/** Parse one form value by type. Throws a readable error for bad input. Empty → null. */
export function parseValue(def: FieldDef, raw: unknown): string | number | boolean | null {
  const s = String(raw ?? "").trim();
  if (!s) return null;
  switch (def.type) {
    case "int": {
      const n = Number(s.replace(/[, ]/g, ""));
      if (!Number.isInteger(n)) throw new Error(`${def.label}: whole number expected (got "${s}").`);
      return n;
    }
    case "dec": {
      const n = Number(s.replace(/[, ]/g, ""));
      if (!Number.isFinite(n)) throw new Error(`${def.label}: number expected (got "${s}").`);
      return n;
    }
    case "bool":
      if (s === "yes") return true;
      if (s === "no") return false;
      throw new Error(`${def.label}: choose Yes or No.`);
    case "date":
      if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new Error(`${def.label}: date expected.`);
      return s;
    case "select":
      if (!def.options?.some(([v]) => v === s)) throw new Error(`${def.label}: invalid choice.`);
      return s;
    default:
      return s.replace(/\s+/g, " ");
  }
}

/** DB value → form string. */
export function toFormValue(def: FieldDef, v: unknown): string {
  if (v == null) return "";
  if (def.type === "bool") return Number(v) === 1 || v === true ? "yes" : "no";
  if (def.type === "date") return String(v).slice(0, 10);
  return String(v);
}
