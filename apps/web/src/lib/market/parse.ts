/**
 * Pure parsers for market facts (docs/MARKET_DATA.md). Used by the automated adapters and by the manual
 * capture form, so staff can type "₹1.25 Cr", "85 L" or "450–520 sq ft" exactly as the source shows it.
 *
 * Nothing here guesses: a string that is not clearly a price / area / configuration returns null.
 */

export const LAKH = 100_000;
export const CRORE = 10_000_000;
/** Plausible bounds for one home's total price (₹5 L … ₹500 Cr), same as lib/enrich/extract.ts. */
export const PRICE_MIN_INR = 5 * LAKH;
export const PRICE_MAX_INR = 500 * CRORE;
/** Plausible carpet area of one residential unit, in sq ft. */
export const CARPET_MIN_SQFT = 100;
export const CARPET_MAX_SQFT = 20_000;
export const SQFT_PER_SQM = 10.7639;

export type PriceParse =
  | { kind: "value"; min: number; max: number | null }
  | { kind: "on_request" };

const ON_REQUEST = /\b(?:on\s+request|price\s+on\s+request|p\.?o\.?r\.?|call\s+for\s+price|ask\s+for\s+price|price\s+not\s+disclosed)\b/i;
const PER_UNIT_AREA = /\/\s*(?:sq\.?\s*(?:ft|m|mt|yd)|sqft|sft|ft²|m²)|\bper\s+(?:sq|square)/i;
const PER_MONTH = /\/\s*(?:mo|month|pm)\b|\bper\s+month\b|\bp\.?m\.?\b|\brent\b/i;

/** Multiplier for a unit word; null if none / unknown. */
function unitMul(u: string | undefined): number | null {
  if (!u) return null;
  const s = u.toLowerCase().replace(/\./g, "");
  if (/^(?:l|lac|lacs|lakh|lakhs|lk)$/.test(s)) return LAKH;
  if (/^(?:cr|crs|crore|crores)$/.test(s)) return CRORE;
  if (/^(?:k|thousand)$/.test(s)) return 1_000;
  return null;
}

const NUM = String.raw`(\d{1,3}(?:,\d{2,3})+|\d+(?:\.\d+)?)`;
const UNIT = String.raw`(lakhs?|lacs?|lk|l|crores?|crs?|cr|k|thousand)\.?`;
// "₹ 1.22 Cr - 1.52 Cr", "85 L to 1.2 Cr", "1.22 – 1.52 Cr", "Rs. 1,25,00,000"
const PRICE_RE = new RegExp(
  String.raw`(?:₹|rs\.?|inr)?\s*${NUM}\s*(?:${UNIT})?(?![a-z])(?:\s*(?:-|–|—|to)\s*(?:₹|rs\.?|inr)?\s*${NUM}\s*(?:${UNIT})?(?![a-z]))?`,
  "i",
);

const toNum = (s: string) => Number(s.replace(/,/g, ""));

/**
 * "₹1.25 Cr" → 1,25,00,000 · "85 L" → 85,00,000 · "₹85 L – 1.2 Cr" → range · "1.22 - 1.52 Cr" → both in crore ·
 * "Rs. 1,25,00,000" → as is · "On request" → { kind: "on_request" } · per-sq-ft or monthly rents → null.
 */
export function parsePriceInr(input: string | null | undefined): PriceParse | null {
  if (input == null) return null;
  const s = String(input).replace(/ /g, " ").trim();
  if (!s) return null;
  if (ON_REQUEST.test(s)) return { kind: "on_request" };
  if (PER_UNIT_AREA.test(s) || PER_MONTH.test(s)) return null;
  const m = PRICE_RE.exec(s);
  if (!m) return null;
  const [, aRaw, aUnit, bRaw, bUnit] = m;
  const aMulExplicit = unitMul(aUnit);
  const bMul = unitMul(bUnit);
  // "1.22 - 1.52 Cr": the first number takes the second's unit.
  const aMul = aMulExplicit ?? (bRaw ? bMul : null) ?? 1;
  const a = toNum(aRaw) * aMul;
  const b = bRaw ? toNum(bRaw) * (bMul ?? aMulExplicit ?? 1) : null;
  const ok = (v: number) => Number.isFinite(v) && v >= PRICE_MIN_INR && v <= PRICE_MAX_INR;
  if (!ok(a)) return null;
  if (b != null && (!ok(b) || b < a)) return { kind: "value", min: Math.round(a), max: null };
  return { kind: "value", min: Math.round(a), max: b == null || Math.round(b) === Math.round(a) ? null : Math.round(b) };
}

export type AreaParse = { min: number; max: number | null; unit: "sqft" | "sqm"; minSqft: number; maxSqft: number | null };

const AREA_NUM = String.raw`(\d{1,2},\d{3}|\d{2,5}(?:\.\d+)?)`;
const SQFT_UNIT = String.raw`sq\.?\s*-?\s*f(?:ee)?t\.?|sqft|sft|ft²|ft2|square\s*f(?:ee|oo)t|sq\.?\s*feet`;
const SQM_UNIT = String.raw`sq\.?\s*-?\s*m(?:tr?s?|eters?|etres?)?\.?|sqm|sq\.?\s*mt\.?|m²|m2|square\s*met(?:er|re)s?`;
const AREA_RE = new RegExp(
  String.raw`${AREA_NUM}\s*(?:(${SQFT_UNIT}|${SQM_UNIT})\s*)?(?:(?:-|–|—|to)\s*${AREA_NUM}\s*)?(${SQFT_UNIT}|${SQM_UNIT})(?![a-z])`,
  "i",
);

/**
 * Carpet-area ranges: "450–520 sq ft", "1,558–1,617 ft²", "411 sq. ft.", "41.8 sq m", "41.80 sq.mt", "38 m²".
 * Square metres are converted to sq ft (×10.7639, rounded). A unit is required: a bare number is not an area.
 */
export function parseAreaSqft(input: string | null | undefined): AreaParse | null {
  if (input == null) return null;
  const s = String(input).replace(/ /g, " ").trim();
  const m = AREA_RE.exec(s);
  if (!m) return null;
  const [, aRaw, aUnitRaw, bRaw, unitRaw] = m;
  // "41 sq m to 450 sq ft" (mixed units) is ambiguous: refuse.
  const isSqm = (u: string) => new RegExp(String.raw`^(?:${SQM_UNIT})$`, "i").test(u.trim());
  if (aUnitRaw && bRaw && isSqm(aUnitRaw) !== isSqm(unitRaw)) return null;
  const unit: "sqft" | "sqm" = isSqm(unitRaw) ? "sqm" : "sqft";
  const a = toNum(aRaw);
  const b = bRaw ? toNum(bRaw) : null;
  const toSqft = (v: number) => (unit === "sqm" ? Math.round(v * SQFT_PER_SQM) : Math.round(v));
  const minSqft = toSqft(a);
  const maxSqft = b == null ? null : toSqft(b);
  const ok = (v: number) => v >= CARPET_MIN_SQFT && v <= CARPET_MAX_SQFT;
  if (!ok(minSqft)) return null;
  if (maxSqft != null && (!ok(maxSqft) || maxSqft < minSqft)) return null;
  return { min: a, max: b, unit, minSqft, maxSqft: maxSqft === minSqft ? null : maxSqft };
}

/** Convert a number typed in a form field (sq ft or sq m) to sq ft; null for empty / invalid. */
export function areaToSqft(value: string | number | null | undefined, unit: "sqft" | "sqm"): number | null {
  if (value == null || value === "") return null;
  const n = typeof value === "number" ? value : Number(String(value).replace(/,/g, "").trim());
  if (!Number.isFinite(n) || n <= 0) return null;
  const sqft = unit === "sqm" ? Math.round(n * SQFT_PER_SQM) : Math.round(n);
  return sqft >= CARPET_MIN_SQFT && sqft <= CARPET_MAX_SQFT ? sqft : null;
}

export type ConfigParse = { label: string; bedrooms: number | null };

/**
 * Residential configuration labels: "2BHK", "2 bhk", "2.5 BHK", "1 RK", "Studio", "3 BHK Duplex", "2 BHK With Deck".
 * Variants keep their suffix ("3 BHK Duplex"); shops, offices and plots return null (not a home configuration).
 */
export function parseConfigLabel(input: string | null | undefined): ConfigParse | null {
  if (input == null) return null;
  const s = String(input).replace(/\s+/g, " ").trim();
  if (!s) return null;
  if (/\b(?:shop|office|showroom|commercial|plot|land|godown|warehouse)\b/i.test(s)) return null;
  const bhk = /(\d+(?:\.5)?)\s*-?\s*bhk\b\s*(.*)$/i.exec(s);
  if (bhk) {
    const n = Number(bhk[1]);
    if (!(n >= 1 && n <= 10)) return null;
    const suffix = bhk[2].replace(/^(?:apartments?|flats?|homes?|units?|residences?)\b/i, "").replace(/[^\w &+-]/g, "").trim();
    const variant = /\b(duplex|penthouse|jodi|with deck|deck|villa|garden|terrace)\b/i.exec(suffix)?.[1];
    return { label: `${bhk[1]} BHK${variant ? ` ${variant.replace(/\b\w/g, (c) => c.toUpperCase()).replace(/^With /, "with ")}` : ""}`, bedrooms: n };
  }
  if (/\b1\s*-?\s*rk\b/i.test(s)) return { label: "1 RK", bedrooms: 0.5 };
  if (/\bstudio\b/i.test(s)) return { label: "Studio", bedrooms: 0.5 };
  return null;
}

const MONTHS: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4, may: 5, jun: 6, june: 6, jul: 7, july: 7,
  aug: 8, august: 8, sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12,
};

/** Possession: "Dec 2027", "December 2027", "01 December 2027", "2027-12", "12/2027" → "2027-12"; "Ready to move" → "ready". */
export function parsePossession(input: string | null | undefined): string | null {
  if (input == null) return null;
  const s = String(input).trim().toLowerCase();
  if (!s) return null;
  if (/\bready\s*(?:to\s*move|possession)?\b|\bimmediate\b|\boc\s+received\b/.test(s)) return "ready";
  const iso = /\b(20\d{2})-(0[1-9]|1[0-2])(?:-\d{2})?\b/.exec(s);
  if (iso) return `${iso[1]}-${iso[2]}`;
  const mon = /\b([a-z]{3,9})\.?,?\s+(20\d{2})\b/.exec(s);
  if (mon && MONTHS[mon[1]]) return `${mon[2]}-${String(MONTHS[mon[1]]).padStart(2, "0")}`;
  const slash = /\b(0?[1-9]|1[0-2])\s*\/\s*(20\d{2})\b/.exec(s);
  if (slash) return `${slash[2]}-${slash[1].padStart(2, "0")}`;
  return null;
}

/** Day-precision date in text ("13 Nov 2026", "2026-11-13") → "2026-11-13"; null otherwise. */
export function parseDay(input: string | null | undefined): string | null {
  if (!input) return null;
  const s = String(input).trim().toLowerCase();
  const iso = /\b(20\d{2})-(0[1-9]|1[0-2])-([0-2]\d|3[01])\b/.exec(s);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const dmy = /\b([0-2]?\d|3[01])\s+([a-z]{3,9})\.?,?\s+(20\d{2})\b/.exec(s);
  if (dmy && MONTHS[dmy[2]]) return `${dmy[3]}-${String(MONTHS[dmy[2]]).padStart(2, "0")}-${dmy[1].padStart(2, "0")}`;
  return null;
}

export type ConfigFact = {
  label: string;
  bedrooms: number | null;
  carpetMinSqft: number | null;
  carpetMaxSqft: number | null;
  priceMin: number | null;
  priceMax: number | null;
};

/** Merge facts with the same label into one row: min of mins, max of maxes. Sorted by bedrooms, then label. */
export function mergeConfigs(rows: ConfigFact[]): ConfigFact[] {
  const groups = new Map<string, ConfigFact[]>();
  for (const r of rows) groups.set(r.label, [...(groups.get(r.label) ?? []), r]);
  const span = (vals: (number | null)[]): [number | null, number | null] => {
    const v = vals.filter((x): x is number => x != null);
    if (!v.length) return [null, null];
    const mn = Math.min(...v);
    const mx = Math.max(...v);
    return [mn, mx === mn ? null : mx];
  };
  const out = [...groups.values()].map((g) => {
    const [cMin, cMax] = span(g.flatMap((r) => [r.carpetMinSqft, r.carpetMaxSqft]));
    const [pMin, pMax] = span(g.flatMap((r) => [r.priceMin, r.priceMax]));
    return { label: g[0].label, bedrooms: g[0].bedrooms, carpetMinSqft: cMin, carpetMaxSqft: cMax, priceMin: pMin, priceMax: pMax };
  });
  return out.sort((a, b) => (a.bedrooms ?? 99) - (b.bedrooms ?? 99) || a.label.localeCompare(b.label));
}

/** "450–520" / "450" / "Unavailable" for display. */
export function formatAreaRange(min: number | null, max: number | null): string {
  if (min == null) return "Unavailable";
  return max != null && max !== min ? `${min.toLocaleString("en-IN")}–${max.toLocaleString("en-IN")}` : min.toLocaleString("en-IN");
}
