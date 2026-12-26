/**
 * Structured unit configurations (owner request 2026-12-16): 1RK, 1 BHK, 1.5 BHK … plus "converted" units
 * (e.g. a 1.5 BHK converted into a 2 BHK) and "jodi" units (two flats sold together, e.g. 1 BHK + 2 BHK).
 * Pure and unit-tested; the label shown everywhere is generated here.
 */

export const UNIT_TYPES = [
  { code: "STUDIO", label: "Studio", bedrooms: 0 },
  { code: "1RK", label: "1 RK", bedrooms: 0.5 },
  { code: "1BHK", label: "1 BHK", bedrooms: 1 },
  { code: "1.5BHK", label: "1.5 BHK", bedrooms: 1.5 },
  { code: "2BHK", label: "2 BHK", bedrooms: 2 },
  { code: "2.5BHK", label: "2.5 BHK", bedrooms: 2.5 },
  { code: "3BHK", label: "3 BHK", bedrooms: 3 },
  { code: "3.5BHK", label: "3.5 BHK", bedrooms: 3.5 },
  { code: "4BHK", label: "4 BHK", bedrooms: 4 },
  { code: "4.5BHK", label: "4.5 BHK", bedrooms: 4.5 },
  { code: "5BHK", label: "5 BHK", bedrooms: 5 },
  { code: "6BHK", label: "6 BHK", bedrooms: 6 },
  { code: "PENTHOUSE", label: "Penthouse", bedrooms: 7 },
  { code: "ROWHOUSE", label: "Row house / Villa", bedrooms: 8 },
  { code: "PLOT", label: "Plot", bedrooms: 9 },
  { code: "SHOP", label: "Shop", bedrooms: 10 },
  { code: "OFFICE", label: "Office", bedrooms: 11 },
  { code: "SHOWROOM", label: "Showroom", bedrooms: 12 },
] as const;

export type UnitCode = (typeof UNIT_TYPES)[number]["code"];
export const CONFIG_TYPES = ["standard", "converted", "jodi"] as const;
export type ConfigType = (typeof CONFIG_TYPES)[number];

export const CONFIG_TYPE_LABEL: Record<ConfigType, string> = {
  standard: "Standard",
  converted: "Converted",
  jodi: "Jodi (combined units)",
};

const BY_CODE = new Map<string, (typeof UNIT_TYPES)[number]>(UNIT_TYPES.map((u) => [u.code, u]));
/** Residential flat types that can be part of a jodi or a conversion. */
export const FLAT_CODES: readonly string[] = UNIT_TYPES.filter((u) => u.bedrooms <= 6).map((u) => u.code);

export function isUnitCode(s: string): s is UnitCode {
  return BY_CODE.has(s);
}

export function unitLabel(code: string): string {
  return BY_CODE.get(code)?.label ?? code;
}

export type StructuredConfig = {
  configType: ConfigType;
  /** The unit (standard), the result of the conversion (converted). Unused for jodi. */
  unitType: string | null;
  /** Converted: what it was converted from (optional). */
  convertedFrom: string | null;
  /** Jodi: the combined units, e.g. ["1BHK", "2BHK"]. */
  jodiUnits: string[];
  /** Free text, only when no unit type applies (older rows, unusual units). */
  customLabel: string | null;
};

/** Checks a structured configuration; returns an error message or null. */
export function validateConfig(c: StructuredConfig): string | null {
  if (c.configType === "jodi") {
    if (c.jodiUnits.length < 2 || c.jodiUnits.length > 3) return "A jodi combines 2 or 3 units: choose at least two.";
    if (c.jodiUnits.some((u) => !FLAT_CODES.includes(u))) return "Choose flat types (1 RK to 6 BHK) for a jodi.";
    return null;
  }
  if (!c.unitType) {
    if (c.configType === "standard" && c.customLabel && /^[\w .+/()&-]{2,60}$/.test(c.customLabel.trim())) return null;
    return "Choose a unit type.";
  }
  if (!isUnitCode(c.unitType)) return "Unknown unit type.";
  if (c.configType === "converted") {
    if (!FLAT_CODES.includes(c.unitType)) return "Only flats (1 RK to 6 BHK) can be converted units.";
    if (c.convertedFrom) {
      if (!FLAT_CODES.includes(c.convertedFrom)) return "Unknown original unit type.";
      if (c.convertedFrom === c.unitType) return "A converted unit must differ from its original type.";
    }
  }
  return null;
}

/** Jodi units sorted smallest first, so 2BHK+1BHK and 1BHK+2BHK are the same configuration. */
export function sortUnits(units: string[]): string[] {
  return [...units].sort((a, b) => (BY_CODE.get(a)?.bedrooms ?? 99) - (BY_CODE.get(b)?.bedrooms ?? 99));
}

/** Display label, e.g. "2 BHK", "2 BHK (converted from 1.5 BHK)", "Jodi: 1 BHK + 2 BHK". Max 60 chars. */
export function configLabel(c: StructuredConfig): string {
  let s: string;
  if (c.configType === "jodi") s = `Jodi: ${sortUnits(c.jodiUnits).map(unitLabel).join(" + ")}`;
  else if (!c.unitType) s = (c.customLabel ?? "").trim();
  else if (c.configType === "converted") s = c.convertedFrom ? `${unitLabel(c.unitType)} (converted from ${unitLabel(c.convertedFrom)})` : `${unitLabel(c.unitType)} (converted)`;
  else s = unitLabel(c.unitType);
  return s.slice(0, 60);
}

/** Sort key and "bedrooms" value: jodi = sum of its units; custom labels parse "N BHK" when present. */
export function configBedrooms(c: StructuredConfig): number | null {
  if (c.configType === "jodi") return Math.min(99, c.jodiUnits.reduce((n, u) => n + (BY_CODE.get(u)?.bedrooms ?? 0), 0));
  if (c.unitType) return BY_CODE.get(c.unitType)?.bedrooms ?? null;
  const m = (c.customLabel ?? "").match(/(\d+(?:\.\d)?)\s*BHK/i);
  return m ? Number(m[1]) : null;
}

/** Best guess of the structure of an older free-text row ("2 BHK", "1RK", "Price range"…), for the edit form. */
export function parseLegacyLabel(label: string): StructuredConfig {
  const t = label.trim();
  const norm = t.toUpperCase().replace(/\s+/g, "");
  if (isUnitCode(norm)) return { configType: "standard", unitType: norm, convertedFrom: null, jodiUnits: [], customLabel: null };
  return { configType: "standard", unitType: null, convertedFrom: null, jodiUnits: [], customLabel: t };
}
