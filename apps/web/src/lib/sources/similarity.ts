/**
 * Pure string similarity and name normalisation for promoter / company matching (Agent E).
 * No I/O. Used by litigation matching; safe to import from scripts, server code and tests.
 */

/** Jaro similarity (0..1). */
export function jaro(a: string, b: string): number {
  if (a === b) return 1;
  const la = a.length, lb = b.length;
  if (!la || !lb) return 0;
  const window = Math.max(0, Math.floor(Math.max(la, lb) / 2) - 1);
  const aHit = new Uint8Array(la), bHit = new Uint8Array(lb);
  let m = 0;
  for (let i = 0; i < la; i++) {
    const lo = Math.max(0, i - window), hi = Math.min(lb - 1, i + window);
    for (let j = lo; j <= hi; j++) {
      if (!bHit[j] && a[i] === b[j]) {
        aHit[i] = 1;
        bHit[j] = 1;
        m++;
        break;
      }
    }
  }
  if (!m) return 0;
  let t = 0, k = 0;
  for (let i = 0; i < la; i++) {
    if (!aHit[i]) continue;
    while (!bHit[k]) k++;
    if (a[i] !== b[k]) t++;
    k++;
  }
  return (m / la + m / lb + (m - t / 2) / m) / 3;
}

/** Jaro–Winkler similarity (0..1); prefix scale 0.1, prefix up to 4 characters (standard). */
export function jaroWinkler(a: string, b: string): number {
  const j = jaro(a, b);
  let p = 0;
  while (p < 4 && p < a.length && p < b.length && a[p] === b[p]) p++;
  return j + p * 0.1 * (1 - j);
}

/** Token-set Dice coefficient (0..1) over whitespace tokens. */
export function tokenDice(a: string, b: string): number {
  const ta = new Set(a.split(" ").filter(Boolean));
  const tb = new Set(b.split(" ").filter(Boolean));
  if (!ta.size || !tb.size) return 0;
  let inter = 0;
  for (const t of ta) if (tb.has(t)) inter++;
  return (2 * inter) / (ta.size + tb.size);
}

/** Canonical legal-form suffixes (applied to whole words after punctuation is removed). */
const SUFFIX_RULES: Array<[RegExp, string]> = [
  [/\bPVT\b|\bPRIV\b/g, "PRIVATE"],
  [/\bLTD\b/g, "LIMITED"],
  [/\bL L P\b|\bLLP\b|\bLIMITED LIABILITY PARTNERSHIP\b/g, "LLP"],
  [/\bCO\b(?= LIMITED| PRIVATE)/g, "COMPANY"],
  [/\bCORPN\b|\bCORP\b/g, "CORPORATION"],
  [/\bDEVS\b|\bDEVLOPERS\b/g, "DEVELOPERS"],
  [/\bCONSTN\b|\bCONSTRUCTIONS?\b/g, "CONSTRUCTION"],
  [/\bASSOC\b|\bASSO\b/g, "ASSOCIATES"],
  [/\bINFRA STRUCTURE\b/g, "INFRASTRUCTURE"],
];

/**
 * Normalise a company / promoter legal name for comparison:
 * upper case, "&" → AND, drop "M/S", punctuation → space, canonical legal-form words ("PVT LTD" → "PRIVATE LIMITED").
 */
export function normCompany(s: string | null | undefined): string {
  if (!s) return "";
  let x = s
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toUpperCase()
    .replace(/&/g, " AND ")
    .replace(/\bM\s*\/\s*S\.?\s*/g, " ")
    .replace(/\./g, " ")
    .replace(/[^A-Z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  for (const [re, rep] of SUFFIX_RULES) x = x.replace(re, rep);
  return x.replace(/\bTHE\b/g, " ").replace(/\s+/g, " ").trim();
}

/** Words that mark an organisation (not a natural person). */
const ORG_WORDS = new Set([
  "PRIVATE", "LIMITED", "LLP", "COMPANY", "CORPORATION", "DEVELOPERS", "DEVELOPER", "BUILDERS", "BUILDER", "REALTY", "REALTORS",
  "REALTOR", "CONSTRUCTION", "INFRA", "INFRASTRUCTURE", "INFRAPROJECTS", "ESTATE", "ESTATES", "ASSOCIATES", "ENTERPRISES", "ENTERPRISE",
  "GROUP", "HOMES", "HOUSING", "PROPERTIES", "PROJECTS", "SPACES", "VENTURES", "LANDMARK", "LANDMARKS", "HOLDINGS", "INDUSTRIES", "TRUST",
  "SOCIETY", "AUTHORITY", "BOARD", "COOPERATIVE", "CO", "OP", "PROMOTERS", "SHELTERS", "LIFESPACES", "INFRATECH", "REAL", "LAND", "LANDS",
  "DEVELOPMENT", "DEVELOPMENTS", "PARTNERS", "FIRM", "BUILDCON", "BUILDTECH", "CONSTRUCTIONS", "INVESTMENTS", "MUNICIPAL", "CIDCO", "MHADA",
]);

/** True when a normalised name contains a word that marks an organisation (company, LLP, firm, authority...). */
export function looksLikeOrganisation(normalised: string): boolean {
  return normalised.split(" ").some((w) => ORG_WORDS.has(w));
}

/** Normalise a person's name (director): upper-case letters only, honorifics dropped. */
export function normPerson(s: string | null | undefined): string {
  if (!s) return "";
  return s
    .toUpperCase()
    .replace(/[^A-Z ]+/g, " ")
    .replace(/\b(MR|MRS|MS|SHRI|SMT|DR|KUM|MISS)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Six-digit Indian pincode found in an address, if any. */
export function pincodeOf(address: string | null | undefined): string | null {
  const m = address?.match(/\b([1-9]\d{2})\s?(\d{3})\b/);
  return m ? m[1] + m[2] : null;
}

const ADDRESS_STOP = new Set(["ROAD", "RD", "NO", "FLOOR", "OFF", "NEAR", "OPP", "BUILDING", "BLDG", "WEST", "EAST", "MUMBAI", "MAHARASHTRA", "INDIA", "THE", "AND", "OF"]);

function addressTokens(s: string): Set<string> {
  return new Set(
    s
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, " ")
      .split(" ")
      .filter((t) => t.length >= 2 && !ADDRESS_STOP.has(t) && !/^\d{6}$/.test(t)),
  );
}

/**
 * Two postal addresses refer to the same place: equal pincodes (when both have one) and at least 60% of the
 * shorter address's significant tokens appear in the other. Conservative on purpose (it raises a match to 0.9).
 */
export function addressesMatch(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  const pa = pincodeOf(a), pb = pincodeOf(b);
  if (pa && pb && pa !== pb) return false;
  const ta = addressTokens(a), tb = addressTokens(b);
  const [small, big] = ta.size <= tb.size ? [ta, tb] : [tb, ta];
  if (small.size < 3) return false;
  let inter = 0;
  for (const t of small) if (big.has(t)) inter++;
  return inter / small.size >= 0.6 && (pa != null && pb != null ? true : inter >= 4);
}
