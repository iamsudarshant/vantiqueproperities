/**
 * Agent C (Entity Resolver): promoter-name, address and identifier normalisation.
 * Pure functions, no I/O.
 *
 * Name normalisation, in order:
 *   1. Unicode fold, upper case. `&` becomes AND. `(I)` becomes INDIA.
 *   2. Strip M/S, M/S., MESSRS prefixes and a leading THE.
 *   3. Split off "(formerly known as …)" parentheticals. They are returned as former names.
 *   4. Turn punctuation into spaces, then canonicalise legal suffixes:
 *      PVT LTD / PVT. LTD. / P LTD / PRIVATE LTD / PVTLTD → PRIVATE LIMITED; LTD → LIMITED;
 *      L.L.P. / LIMITED LIABILITY PARTNERSHIP → LLP; a trailing CO → COMPANY.
 *   5. Collapse runs of single-letter initials ("D P HOMES" → "DP HOMES").
 * The comparison key is the normalised name without spaces, so "BUILD TECH" and "BUILDTECH" match.
 */

export type PromoterType =
  | "company" | "llp" | "partnership" | "proprietorship" | "individual" | "government" | "trust" | "society" | "other";

export type NormalisedName = {
  /** Readable canonical form, e.g. "XYZ PRIVATE LIMITED". */
  name: string;
  /** Comparison key: `name` without spaces. Empty when the input has no letters or digits. */
  key: string;
  /** Normalised names from "(formerly known as …)" parentheticals. */
  formerNames: { name: string; key: string }[];
};

const FORMERLY = /\(\s*(?:FORMERLY(?:\s+KNOWN\s+AS)?|FORMERLY\s+NAMED|ERSTWHILE|FKA|F\s*K\s*A|EARLIER\s+KNOWN\s+AS)\s*[:.-]?\s*([^)]*)\)?/g;

/** Fold accents, upper-case, unify ampersands and dashes. */
function fold(s: string): string {
  return s
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toUpperCase()
    .replace(/[‐-―]/g, "-")
    .replace(/&/g, " AND ");
}

const PREFIX = /^\s*(?:M\s*\/\s*S\b\.?|MESS?ERS\b\.?|MESSRS\b\.?)\s*/;

/** Token-level suffix canonicalisation. Order matters: longest forms first. */
const SUFFIX_RULES: [RegExp, string][] = [
  [/\bLIMITED LIABILITY PARTNERSHIP\b/g, "LLP"],
  [/\bL L P\b/g, "LLP"],
  [/\bPVTLTD\b/g, "PRIVATE LIMITED"],
  [/\bPRIVATELIMITED\b/g, "PRIVATE LIMITED"],
  [/\b(?:PVT|PVTE|PRIVTE|PRAIVATE|PRIVET)\b/g, "PRIVATE"],
  [/\b(?:LTD|LTDS|LTDC|LIMTED|LIMTIED|LIMITD|LIMITTED|LIMITEDD|LIMIITED|LIMIED|LMITED|LIMITE)\b/g, "LIMITED"],
  [/\bPRIVATE LTS\b/g, "PRIVATE LIMITED"],
  [/\bP LIMITED\b/g, "PRIVATE LIMITED"],
  [/\bPRIVATE PRIVATE LIMITED\b/g, "PRIVATE LIMITED"],
  [/\bCO OPERATIVE\b/g, "COOPERATIVE"],
  [/\bCO OP\b/g, "COOPERATIVE"],
  [/\bCOOP\b/g, "COOPERATIVE"],
  [/\bCO$/g, "COMPANY"],
];

/** "D P HOMES" → "DP HOMES"; a lone initial stays as it is. */
function collapseInitials(tokens: string[]): string[] {
  const out: string[] = [];
  let run = "";
  for (const t of tokens) {
    if (/^[A-Z]$/.test(t)) {
      run += t;
      continue;
    }
    if (run) out.push(run);
    run = "";
    out.push(t);
  }
  if (run) out.push(run);
  return out;
}

function canonical(raw: string): string {
  let s = raw
    .replace(/\(\s*I\s*\)/g, " INDIA ")
    .replace(/[.]/g, " ")
    .replace(/[^A-Z0-9 ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  // "P LTD" must be read before single-letter initials are merged into one word.
  s = s.replace(/\bP LTD$/, "PRIVATE LIMITED").replace(/\bPVT LTS$/, "PRIVATE LIMITED");
  // Suffix glued to the last word: "GUNDECHACONSTRUCTIONPVTLTD", "SMB PROPERTIESLLP".
  s = s.replace(/([A-Z0-9]{3,}?)(PRIVATELIMITED|PVTLTD|PRIVATELTD)$/, "$1 PRIVATE LIMITED").replace(/([A-Z0-9]{3,}?)LLP$/, "$1 LLP");
  for (const [re, rep] of SUFFIX_RULES) s = s.replace(re, rep);
  s = s.replace(/^THE /, "");
  const tokens = s.split(" ").filter(Boolean);
  // Keep the canonical suffix words intact while collapsing initials elsewhere.
  return collapseInitials(tokens).join(" ").replace(/\s+/g, " ").trim();
}

export const nameKey = (normalised: string) => normalised.replace(/[^A-Z0-9]/g, "");

/** Normalise a promoter legal name. See the module comment for the rules. */
export function normalisePromoterName(raw: string): NormalisedName {
  let s = fold(raw ?? "").replace(PREFIX, "");
  const formerNames: { name: string; key: string }[] = [];
  s = s.replace(FORMERLY, (_m, inner: string) => {
    const n = canonical(String(inner).replace(PREFIX, ""));
    if (nameKey(n).length >= 4) formerNames.push({ name: n, key: nameKey(n) });
    return " ";
  });
  // A second, nested prefix after stripping ("M/S. M/S ...") is rare but harmless to remove.
  s = s.replace(PREFIX, "");
  const name = canonical(s);
  return { name, key: nameKey(name), formerNames };
}

/* ---------------------------------------------------------------------------
 * Promoter type from the name. Only clear cases; everything else stays null.
 * ------------------------------------------------------------------------- */
const SOCIETY = /\b(?:COOPERATIVE|CHS|HOUSING SOCIETY|SOCIETY|SAHAKARI|GRIHA NIRMAN SANSTHA)\b/;
const GOVERNMENT = /\b(?:AUTHORITY|MUNICIPAL CORPORATION|MUNICIPAL COUNCIL|NAGAR PARISHAD|NAGAR PANCHAYAT|ZILLA PARISHAD|GOVERNMENT OF|COLLECTOR)\b/;
const TRUST = /\b(?:TRUST|TRUSTEES|DEVASTHAN|WAKF)\b/;
// SHRI / SHREE / MS are left out: "SHRI KRISHNA VASTU" is a firm, and "MS" is often a mistyped "M/S".
const HONORIFIC = /^(?:MR|MRS|SMT|SHRIMATI|KUMARI|DR)\s/;
const BUSINESS = /\b(?:DEVELOPERS?|BUILDERS?|CONSTRUCTIONS?|ENTERPRISES?|REALTY|REALTORS?|REALITY|ASSOCIATES|HOMES?|INFRA\w*|ESTATES?|PROPERT(?:Y|IES)|GROUP|CORPORATION|COMPANY|SONS|BROTHERS|PARTNERS|VENTURES|HOUSING|SPACES?|LIFESPACES?|PROJECTS?|BUILDCON|BUILDTECH|PROMOTERS|AND|LAND|HEIGHTS|TRADERS|INDUSTRIES|AGENCIES|FIRM|JV|JOINT VENTURE|AOP|OTHERS)\b/;

/**
 * Infer a promoter type from a NORMALISED name (output of normalisePromoterName().name).
 * Private Limited / Limited → company; LLP → llp; co-operative societies → society; trusts → trust;
 * named public authorities → government; an honorific with no business word → individual.
 * "& Co", "Associates", "Developers" without a company suffix → null (partnership vs proprietorship is not knowable).
 */
export function inferPromoterType(normalised: string): PromoterType | null {
  const n = ` ${normalised} `;
  if (/\sLLP\s/.test(n)) return "llp";
  if (SOCIETY.test(normalised)) return "society";
  if (/\s(?:PRIVATE LIMITED|LIMITED)\s/.test(n)) return "company";
  if (GOVERNMENT.test(normalised)) return "government";
  if (TRUST.test(normalised)) return "trust";
  if (/\bPROPRIETOR(?:SHIP)?\b/.test(normalised)) return "proprietorship";
  if (/\bPARTNERSHIP FIRM\b/.test(normalised)) return "partnership";
  if (HONORIFIC.test(normalised) && !BUSINESS.test(normalised)) return "individual";
  return null;
}

/** Registry applicability: individuals, firms, societies, trusts and authorities have no CIN/LLPIN. */
export function registryApplicable(t: PromoterType | null): boolean | null {
  if (t == null) return null;
  return t === "company" || t === "llp";
}

/* ---------------------------------------------------------------------------
 * Registered address (for "shared address" evidence).
 * ------------------------------------------------------------------------- */
const ADDRESS_ABBR: [RegExp, string][] = [
  [/\bRD\b/g, "ROAD"],
  [/\bMARG\b/g, "ROAD"],
  [/\bOPP\b/g, "OPPOSITE"],
  [/\bBLDG\b/g, "BUILDING"],
  [/\bAPTS?\b/g, "APARTMENT"],
  [/\bSOC\b/g, "SOCIETY"],
  [/\bFLR\b/g, "FLOOR"],
  [/\b(?:NO|NUMBER)\b/g, ""],
  [/\b(?:MAHARASHTRA|INDIA|MH)\b/g, ""],
  [/\b(?:W|WEST)\b/g, "WEST"],
  [/\b(?:E|EAST)\b/g, "EAST"],
];

/**
 * Comparison key for a registered address, or null when it is too vague to link two companies
 * (needs a 6-digit pincode and at least 4 other words).
 */
export function normaliseAddress(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let s = fold(raw).replace(/[^A-Z0-9 ]+/g, " ");
  for (const [re, rep] of ADDRESS_ABBR) s = s.replace(re, rep);
  s = s.replace(/\s+/g, " ").trim();
  const pin = s.match(/\b[1-9]\d{5}\b/)?.[0];
  if (!pin) return null;
  const words = s.replace(/\b[1-9]\d{5}\b/g, "").split(" ").filter(Boolean);
  if (words.length < 4) return null;
  return `${words.join(" ")} ${pin}`;
}

/* ---------------------------------------------------------------------------
 * Identifiers.
 * ------------------------------------------------------------------------- */
export const CIN_RE = /^[LU]\d{5}[A-Z]{2}\d{4}[A-Z]{3}\d{6}$/;
export const LLPIN_RE = /^[A-Z]{3}-\d{4}$/;
export const DIN_RE = /^\d{8}$/;
export const PAN_RE = /^[A-Z]{5}\d{4}[A-Z]$/;

export const cleanId = (s: string | null | undefined) => (s ?? "").toUpperCase().replace(/\s+/g, "").trim();

/** "cin" | "llpin" | null for a CIN or LLPIN typed in any case, with spaces removed. */
export function identifierKind(value: string | null | undefined): "cin" | "llpin" | null {
  const v = cleanId(value);
  if (CIN_RE.test(v)) return "cin";
  if (LLPIN_RE.test(v)) return "llpin";
  return null;
}

export const isValidDin = (v: string | null | undefined) => DIN_RE.test((v ?? "").trim());
/** Only an unmasked PAN is usable as linking evidence; a masked one ("AAACX****K") is not. */
export const isFullPan = (v: string | null | undefined) => PAN_RE.test(cleanId(v));
