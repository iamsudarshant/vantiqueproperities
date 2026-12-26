/**
 * Due-diligence value normalisation (pure, unit-tested; docs/DUE_DILIGENCE_SPEC.md §2, §6).
 *
 * Every function keeps the verbatim original elsewhere (extracted_fields.original_value); these only produce the
 * normalized form. Nothing here guesses: an unparseable value normalizes to null and the caller marks it for review.
 */

export const SQM_TO_SQFT = 10.7639104167;

/** MMR envelope used across the app (projects / location_candidates CHECK constraints). */
export const MMR_BBOX = { latMin: 18.0, latMax: 20.5, lngMin: 72.0, lngMax: 74.0 } as const;

/** Placeholder strings that mean "no value" (kept verbatim in L1, normalized to null). */
const NULLISH = new Set(["", "null", "undefined", "na", "n/a", "n.a.", "-", "--", "nil", "none", "not applicable"]);

export function isBlank(v: unknown): boolean {
  if (v === null || v === undefined) return true;
  if (typeof v === "string") return NULLISH.has(v.trim().toLowerCase());
  return false;
}

/** Trimmed, whitespace-collapsed text; placeholder strings ("null", "NA", "-") → null. */
export function cleanText(v: unknown): string | null {
  if (isBlank(v)) return null;
  if (typeof v === "object") return null;
  const s = String(v).replace(/\s+/g, " ").trim();
  return s === "" ? null : s;
}

/* ------------------------------------------------------------------ dates */

/**
 * dd/mm/yyyy (also d/m/yyyy, dd-mm-yyyy, dd.mm.yyyy, "15/09/2017, 2:55 PM") → "yyyy-mm-dd".
 * Already-ISO dates pass through. Impossible dates (31/02/2020) → null.
 */
export function parseDate(v: unknown): string | null {
  const s = cleanText(v);
  if (!s) return null;
  let d: number, m: number, y: number;
  const iso = /^(\d{4})-(\d{2})-(\d{2})(?:[ T].*)?$/.exec(s);
  const dmy = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})(?:\b|,|\s|$)/.exec(s);
  if (iso) [y, m, d] = [Number(iso[1]), Number(iso[2]), Number(iso[3])];
  else if (dmy) [d, m, y] = [Number(dmy[1]), Number(dmy[2]), Number(dmy[3])];
  else return null;
  if (y < 1900 || y > 2100 || m < 1 || m > 12 || d < 1) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** "31/05/2017, 1:49 PM" → "2017-05-31 13:49:00" (wall-clock as shown, IST). Date only → "yyyy-mm-dd 00:00:00". */
export function parseDateTime(v: unknown): string | null {
  const s = cleanText(v);
  const date = parseDate(s);
  if (!date || !s) return null;
  const t = /(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AP]M)?/i.exec(s.replace(/^[^,\s]+[,\s]+/, ""));
  if (!t) return `${date} 00:00:00`;
  let h = Number(t[1]);
  const ap = t[4]?.toUpperCase();
  if (ap === "PM" && h < 12) h += 12;
  if (ap === "AM" && h === 12) h = 0;
  if (h > 23 || Number(t[2]) > 59) return `${date} 00:00:00`;
  return `${date} ${String(h).padStart(2, "0")}:${t[2]}:${t[3] ?? "00"}`;
}

/* ------------------------------------------------------------------ numbers */

/** "1,601.30" → 1601.3. Rejects anything that is not one plain number (e.g. "12 and 14", "4A"). */
export function parseNumber(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  const s = cleanText(v);
  if (!s) return null;
  const t = s.replace(/,/g, "").replace(/\s/g, "");
  if (!/^-?\d+(\.\d+)?$/.test(t)) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

export function parseInteger(v: unknown): number | null {
  const n = parseNumber(v);
  return n != null && Number.isInteger(n) ? n : null;
}

export const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export type Area = { original: string | null; sqm: number | null; sqft: number | null };

/** Square metres as shown → { original, sqm, sqft = sqm × 10.7639104167 (2 dp) }. */
export function parseSqm(v: unknown): Area {
  const original = v == null ? null : String(v);
  const sqm = parseNumber(v);
  return { original, sqm, sqft: sqm == null ? null : round2(sqm * SQM_TO_SQFT) };
}

export function sqmToSqft(sqm: number | null | undefined): number | null {
  return sqm == null || !Number.isFinite(sqm) ? null : round2(sqm * SQM_TO_SQFT);
}

/* ------------------------------------------------------------------ booleans */

/** "Yes"/"No" (also Y/N, true/false, checked/unchecked) → boolean; anything else → null. */
export function parseYesNo(v: unknown): boolean | null {
  if (typeof v === "boolean") return v;
  const s = cleanText(v)?.toLowerCase();
  if (!s) return null;
  if (["yes", "y", "true", "1", "checked"].includes(s)) return true;
  if (["no", "n", "false", "0", "unchecked"].includes(s)) return false;
  return null;
}

/* ------------------------------------------------------------------ coordinates */

export type CoordCheck =
  | { ok: true; lat: number; lng: number }
  | { ok: false; lat: number | null; lng: number | null; reason: "missing" | "zero" | "not_numeric" | "outside_mmr" | "swapped" };

/**
 * Screenshot lat/long. Blank → missing; 0,0 (or either axis 0) → zero ("coordinates missing", never a pin);
 * outside the MMR envelope → outside_mmr; values that would be inside MMR if swapped → swapped (still invalid).
 */
export function checkCoords(latRaw: unknown, lngRaw: unknown): CoordCheck {
  if (isBlank(latRaw) || isBlank(lngRaw)) return { ok: false, lat: null, lng: null, reason: "missing" };
  const lat = parseNumber(latRaw), lng = parseNumber(lngRaw);
  if (lat == null || lng == null) return { ok: false, lat, lng, reason: "not_numeric" };
  if (lat === 0 || lng === 0) return { ok: false, lat, lng, reason: "zero" };
  if (inMmr(lat, lng)) return { ok: true, lat, lng };
  if (inMmr(lng, lat)) return { ok: false, lat, lng, reason: "swapped" };
  return { ok: false, lat, lng, reason: "outside_mmr" };
}

export function inMmr(lat: number, lng: number): boolean {
  const b = MMR_BBOX;
  return Number.isFinite(lat) && Number.isFinite(lng) && lat >= b.latMin && lat <= b.latMax && lng >= b.lngMin && lng <= b.lngMax;
}

/** Great-circle distance in metres. */
export function distanceM(aLat: number, aLng: number, bLat: number, bLng: number): number {
  const R = 6_371_008.8, rad = Math.PI / 180;
  const dLat = (bLat - aLat) * rad, dLng = (bLng - aLng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(aLat * rad) * Math.cos(bLat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/* ------------------------------------------------------------------ identifiers */

/**
 * MahaRERA registration numbers: P + 11 digits (P51800000373, P99000012345) or P[R|M|C|P] + 13 digits
 * (PR1180002601256, PM1180002502849). Spaces/dashes inside are tolerated; anything else → null.
 */
export const REGISTRATION_RE = /^(P\d{11}|P[RMCP]\d{13})$/;

export function normalizeRegistrationNo(v: unknown): string | null {
  const s = cleanText(v);
  if (!s) return null;
  const t = s.toUpperCase().replace(/[\s-]/g, "");
  return REGISTRATION_RE.test(t) ? t : null;
}

/** First registration number found in free text (OCR). */
export function findRegistrationNo(text: string): string | null {
  const m = /\bP\s*[RMCP]?\s*(?:\d\s*){11,13}\b/i.exec(text.toUpperCase());
  if (!m) return null;
  const compact = m[0].replace(/\s/g, "");
  if (REGISTRATION_RE.test(compact)) return compact;
  // OCR may glue trailing digits; try the strict prefixes.
  const a = /^P\d{11}/.exec(compact)?.[0];
  const b = /^P[RMCP]\d{13}/.exec(compact)?.[0];
  return b ?? a ?? null;
}

export const IFSC_RE = /^[A-Z]{4}0[A-Z0-9]{6}$/;

export function normalizeIfsc(v: unknown): { value: string | null; valid: boolean } {
  const s = cleanText(v)?.toUpperCase().replace(/\s/g, "") ?? null;
  return { value: s, valid: s != null && IFSC_RE.test(s) };
}

export function normalizePincode(v: unknown): string | null {
  const s = cleanText(v)?.replace(/\s/g, "");
  return s && /^[1-9]\d{5}$/.test(s) ? s : null;
}

export const CIN_RE = /^[LU]\d{5}[A-Z]{2}\d{4}[A-Z]{3}\d{6}$/;
export const LLPIN_RE = /^[A-Z]{3}-\d{4}$/;
export const GSTIN_RE = /^\d{2}[A-Z]{5}\d{4}[A-Z][A-Z0-9]Z[A-Z0-9]$/;

/** Masked account numbers ("XXXXXXXX1234", "XXXX…"): sensitive, never normalized or compared. */
export function isMaskedAccount(v: unknown): boolean {
  const s = cleanText(v);
  return !!s && /x{3,}/i.test(s);
}

/** Field paths that hold bank account numbers (L1 only; never shown in dossiers or compared). */
export function isSensitivePath(path: string): boolean {
  return /(^|\.)bank\.[^.]*account/i.test(path) || /accountNo|accountNumber/i.test(path);
}

/* ------------------------------------------------------------------ units & parking */

export type UnitType = { raw: string; label: string; bhk: number | null; kind: "residential" | "commercial" | "other" };

/**
 * Apartment type as printed ("2 BHK", "1BEDREFUGE", "ONEANDHALF", "Shop", "2BEDPENTHOUSE") → a label plus a parsed BHK
 * count where the text states one. Nothing is invented: unknown labels keep bhk = null.
 */
export function parseUnitType(v: unknown): UnitType | null {
  const raw = cleanText(v);
  if (!raw) return null;
  const s = raw.toUpperCase().replace(/\s+/g, " ");
  let bhk: number | null = null;
  const words: Record<string, number> = { ONE: 1, TWO: 2, THREE: 3, FOUR: 4, FIVE: 5, SIX: 6 };
  const m = /(\d+(?:\.\d+)?)\s*(?:BHK|RK|BED|B\.?H\.?K|BR\b|BEDROOM)/.exec(s);
  if (m) bhk = Number(m[1]);
  else if (/\bRK\b|^1\s*RK/.test(s)) bhk = 0.5;
  else {
    const w = /^(ONE|TWO|THREE|FOUR|FIVE|SIX)\s*(AND\s*HALF)?/.exec(s.replace(/\s/g, "") === s ? s : s.replace(/\s+/g, ""));
    if (w) bhk = words[w[1]] + (w[2] ? 0.5 : 0);
    else if (/ONEANDHALF/.test(s.replace(/\s/g, ""))) bhk = 1.5;
  }
  if (/\b1\s*RK\b|^RK$/.test(s)) bhk = 0.5;
  const commercial = /SHOP|OFFICE|COMMERCIAL|SHOWROOM|RETAIL|GODOWN|WAREHOUSE|STORE/.test(s);
  const kind = commercial ? "commercial" : bhk != null || /FLAT|APARTMENT|PENTHOUSE|DUPLEX|STUDIO|VILLA|ROW ?HOUSE|BUNGALOW/.test(s) ? "residential" : "other";
  return { raw, label: raw, bhk, kind };
}

export const PARKING_TYPES = ["open", "covered", "podium", "stilt", "basement", "stack", "separate_building", "mechanical", "other"] as const;
export type ParkingType = (typeof PARKING_TYPES)[number];

/** MahaRERA parking row labels → canonical type (label kept verbatim elsewhere). */
export function parseParkingType(v: unknown): ParkingType | null {
  const s = cleanText(v)?.toLowerCase();
  if (!s) return null;
  if (/stack/.test(s)) return "stack";
  if (/mechani|puzzle/.test(s)) return "mechanical";
  if (/podium|upper parking/.test(s)) return "podium";
  if (/stilt|ground/.test(s)) return "stilt";
  if (/basement|cellar/.test(s)) return "basement";
  if (/separate building|multi.?level|parking tower/.test(s)) return "separate_building";
  if (/closed|covered|garage/.test(s)) return "covered";
  if (/open/.test(s)) return "open";
  return "other";
}

/** Parking columns that are counts by vehicle kind (sum should equal the row's printed total). */
export const PARKING_COUNT_KEYS = ["twoWheeler", "fourWheeler", "vehicleBus", "visitor"] as const;

/** Printed total vs sum of the type columns. null when either side is unreadable. */
export function parkingTotalMismatch(row: Record<string, unknown>): { sum: number; total: number } | null {
  const total = parseInteger(row.total);
  const parts = PARKING_COUNT_KEYS.map((k) => (row[k] === undefined ? 0 : parseInteger(row[k])));
  if (total == null || parts.some((p) => p == null)) return null;
  const sum = (parts as number[]).reduce((a, b) => a + b, 0);
  return sum === total ? null : { sum, total };
}

/* ------------------------------------------------------------------ sanity checks (flag, never drop) */

export type Flag = { code: string; message: string };

export function carpetAreaFlag(sqm: number | null): Flag | null {
  if (sqm == null) return null;
  if (sqm < 10) return { code: "carpet_area_too_small", message: `Carpet area ${sqm} sqm is below 10 sqm per unit; check the reading.` };
  if (sqm > 2000) return { code: "carpet_area_too_large", message: `Carpet area ${sqm} sqm is above 2000 sqm per unit; check the reading.` };
  return null;
}

/** Every land-area field holding the same value (often a copy error on the page). Needs ≥ 3 values to flag. */
export function landAreasAllEqualFlag(land: Record<string, unknown> | null | undefined): Flag | null {
  if (!land) return null;
  const vals = ["approvedLayoutAreaSqm", "projectLandAreaSqm", "permissibleBuiltupSqm", "sanctionedBuiltupSqm", "rgOpenSpaceSqm"]
    .map((k) => parseNumber(land[k]))
    .filter((n): n is number => n != null && n > 0);
  if (vals.length >= 4 && vals.every((n) => n === vals[0])) {
    return { code: "land_areas_identical", message: `All land-area fields show the same value (${vals[0]} sqm).` };
  }
  return null;
}

const AUTHORITY_WORDS = /\b(authority|corporation|council|municipal|nagar|parishad|panchayat|development|board|government|collector|cidco|mmrda|mcgm|sra|mhada|nmmc|tmc|kdmc|vvmc|smart|planning|town|city|zilla|district|office|department|dept|ulb|ltd|limited|corp|slum|rehabilitation|rehabilatation|mbmc|bmc|pmrda|bnmc|nmrda|reserve|railway|port|trust|airport|navy|defence)\b/i;

/** A planning authority value that reads like a person's name (2–4 capitalised words, no institutional word). */
export function looksLikePersonName(v: unknown): boolean {
  const s = cleanText(v);
  if (!s || AUTHORITY_WORDS.test(s) || /\d/.test(s)) return false;
  if (/^(others?|na)$/i.test(s)) return false;
  const words = s.replace(/^(mr|mrs|ms|shri|smt|dr)\.?\s+/i, "").split(/\s+/);
  return words.length >= 2 && words.length <= 4 && words.every((w) => /^[A-Za-z][A-Za-z.'-]*$/.test(w));
}

/* ------------------------------------------------------------------ names */

const LEGAL_SUFFIX = /\b(PRIVATE|PVT|LIMITED|LTD|LLP|CO|COMPANY|CORPORATION|CORP|INC|M\/S|MS|MESSRS|THE|AND|&)\b/g;

/** Comparison key for company / person names: case, punctuation, legal suffixes and plural "S" ignored. */
export function nameKey(v: unknown): string {
  const s = cleanText(v)?.toUpperCase() ?? "";
  return s
    .replace(/M\/S\.?/g, " ")
    .replace(/[.,()'"/\\-]/g, " ")
    .replace(LEGAL_SUFFIX, " ")
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => (w.length > 3 && w.endsWith("S") ? w.slice(0, -1) : w))
    .map((w) => w.replace(/REALITY/g, "REALTY"))
    .join(" ")
    .trim();
}

export function sameName(a: unknown, b: unknown): boolean {
  const ka = nameKey(a).replace(/\s/g, ""), kb = nameKey(b).replace(/\s/g, "");
  return ka !== "" && ka === kb;
}

/** Respondents in a complaint (comma-separated) that name none of the promoter keys. */
export function respondentsMismatch(respondent: unknown, promoterName: unknown): boolean {
  const p = nameKey(promoterName);
  const r = cleanText(respondent);
  if (!p || !r) return false;
  const parts = r.split(/,|\/| and /i).map(nameKey).filter((x) => x.length > 2);
  if (!parts.length) return false;
  const first = p.split(" ")[0];
  return !parts.some((x) => x === p || x.includes(p) || p.includes(x) || (first.length >= 4 && x.split(" ")[0] === first));
}

/* ------------------------------------------------------------------ generic field normalizer */

export type Normalized = { value: string | null; unit: string | null; flags: Flag[]; sensitive: boolean };

const lastKey = (path: string) => path.replace(/\[\d+\]/g, "").split(".").pop() ?? path;

/**
 * Normalize one leaf value by its field path (SCHEMA.md keys plus the extractors' extra camelCase keys).
 * Returns the normalized string form stored in extracted_fields.normalized_value.
 */
export function normalizeField(path: string, raw: unknown): Normalized {
  const key = lastKey(path);
  const flags: Flag[] = [];
  const out = (value: string | number | boolean | null, unit: string | null = null): Normalized => ({
    value: value == null ? null : typeof value === "boolean" ? (value ? "true" : "false") : String(value), unit, flags, sensitive: false,
  });
  if (isSensitivePath(path)) return { value: null, unit: null, flags, sensitive: true };
  if (raw === null || raw === undefined) return out(null);
  if (typeof raw === "boolean") return out(raw);

  if (key === "registrationNumber" || key === "reraNumber") {
    const r = normalizeRegistrationNo(raw);
    if (!r && !isBlank(raw)) flags.push({ code: "registration_format", message: `"${String(raw)}" is not a MahaRERA registration number.` });
    return out(r);
  }
  if (/Sqm$/i.test(key) || /^carpetArea/i.test(key) || key === "projectArea") {
    const a = parseSqm(raw);
    if (a.sqm == null && !isBlank(raw)) flags.push({ code: "not_numeric", message: `Area "${String(raw)}" is not a number.` });
    if (/carpet/i.test(key)) {
      const f = carpetAreaFlag(a.sqm);
      if (f) flags.push(f);
    }
    return out(a.sqm, "sqm");
  }
  if (key === "latitude" || key === "longitude") {
    const n = parseNumber(raw);
    if (n === 0) flags.push({ code: "coordinate_zero", message: "Coordinate is 0 (coordinates missing)." });
    return out(n === 0 ? null : n, "deg");
  }
  if (key === "uploadedAt" || key === "appliedDate") return out(parseDateTime(raw)?.replace(/ 00:00:00$/, "") ?? null);
  if (/(date|Date|Completion|completion)$/.test(key) || key === "date") {
    const d = parseDate(raw);
    if (!d && !isBlank(raw)) flags.push({ code: "date_format", message: `Date "${String(raw)}" is not dd/mm/yyyy.` });
    return out(d, "date");
  }
  if (key === "answer" || key === "availableInCersai" || key === "litigationStatus" || /^is[A-Z]/.test(key) || key === "ccOneYearOld") {
    const b = parseYesNo(raw);
    return b == null ? out(cleanText(raw)) : out(b);
  }
  if (key === "securedAmount" || /amount$/i.test(key)) {
    const n = parseNumber(raw);
    return out(n, n == null ? null : "INR");
  }
  if (key === "pincode") {
    const p = normalizePincode(raw);
    if (!p && !isBlank(raw)) flags.push({ code: "pincode_format", message: `Pincode "${String(raw)}" is not 6 digits.` });
    return out(p);
  }
  if (key === "ifsc") {
    const f = normalizeIfsc(raw);
    if (f.value && !f.valid) flags.push({ code: "ifsc_format", message: `IFSC "${f.value}" is not a valid IFSC format.` });
    return out(f.value);
  }
  if (/^(count|total|sanctionedFloors|sanctioned.*Floors?|.*HabitableFloors?|twoWheeler|fourWheeler|vehicleBus|visitor|allotted2w|allotted4w|residential(Units)?|nonResidential(Units)?|totalApartments.*|totalUnits.*|sanctionedApartments.*|totalWings?|totalSanctioned.*)$/.test(key)) {
    const n = parseInteger(raw);
    if (n == null && !isBlank(raw)) flags.push({ code: "not_integer", message: `"${String(raw)}" is not a whole number.` });
    return out(n);
  }
  if (key === "cinNumber" || key === "llpinNumber" || key === "gstinNumber") {
    const s = cleanText(raw)?.toUpperCase().replace(/\s/g, "") ?? null;
    const re = key === "cinNumber" ? CIN_RE : key === "llpinNumber" ? LLPIN_RE : GSTIN_RE;
    if (s && !re.test(s)) flags.push({ code: `${key}_format`, message: `${key} "${s}" does not match the expected format.` });
    return out(s);
  }
  if (key === "planningAuthority" || key === "planningAuthorityFullName") {
    if (looksLikePersonName(raw)) flags.push({ code: "authority_person_name", message: `Planning authority "${String(raw)}" looks like a person's name.` });
  }
  return out(cleanText(raw));
}

/** Levenshtein-based similarity of two name keys (0–1). */
export function nameSimilarity(a: unknown, b: unknown): number {
  const x = nameKey(a), y = nameKey(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  const m = x.length, n = y.length;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1));
    prev = cur;
  }
  return 1 - prev[n] / Math.max(m, n);
}

/** Same entity spelt differently (e.g. "Mahrashtra Police…" vs "Maharashtra Police…"): similar but not equal. */
export function isSpellingVariant(a: unknown, b: unknown): boolean {
  const s = nameSimilarity(a, b);
  return s >= 0.85 && s < 1;
}
