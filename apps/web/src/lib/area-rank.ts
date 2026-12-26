/**
 * Area-first ordering for the explore list (owner request 2026-11-18): projects in Malad, Kandivali, Goregaon,
 * Jogeshwari, Andheri and Borivali come first, in that order, then everything else in the existing order.
 *
 * Pure module (no DB access): the same rules are used by `areaRankOf()` (unit-tested) and by the SQL expression
 * `areaRankSql()` that `listProjects` puts at the front of the default ORDER BY, so pagination stays correct.
 *
 * Signals, strongest first (the first signal that names a priority area decides):
 *  1. the MahaRERA address (rera_project_details street + locality) and projects.address;
 *  2. the pincode (postal micro-market; MahaRERA's "taluka" is not used, because Borivali taluka also covers
 *     Malad, Kandivali and Goregaon);
 *  3. the project name (e.g. "Building on CTS 283 of Kandivali West").
 */

export type PriorityArea = { key: string; label: string; rank: number; pattern: string; pincodes: Record<string, "East" | "West"> };

/**
 * Spelling variants seen in MahaRERA filings ("Kandivli", "Kandiwali", "Goregoan", "Jogeshweri", "Maldad West").
 * Patterns are written for both JS RegExp (flag i) and MariaDB REGEXP (PCRE): no lookbehind, no named groups.
 */
export const PRIORITY_AREAS: PriorityArea[] = [
  {
    key: "malad", label: "Malad", rank: 1,
    // Malvani / Malwani is part of Malad West.
    pattern: "mal(a|aa)?d|maldad|mal[vw]a?ni|malawani",
    pincodes: { "400064": "West", "400095": "West", "400097": "East" },
  },
  { key: "kandivali", label: "Kandivali", rank: 2, pattern: "kandi[vw]a?li|kandivl?i|charkop", pincodes: { "400067": "West", "400101": "East" } },
  { key: "goregaon", label: "Goregaon", rank: 3, pattern: "gor[ae]?g(a|o)(o|a)?n|goregaum", pincodes: { "400062": "West", "400104": "West", "400063": "East" } },
  { key: "jogeshwari", label: "Jogeshwari", rank: 4, pattern: "joges?h?w[ae]?[ae]?ri|jogeswari", pincodes: { "400102": "West", "400060": "East" } },
  {
    key: "andheri", label: "Andheri", rank: 5, pattern: "andh?eri|versova",
    pincodes: { "400053": "West", "400058": "West", "400061": "West", "400047": "East", "400059": "East", "400069": "East", "400093": "East", "400099": "East" },
  },
  { key: "borivali", label: "Borivali", rank: 6, pattern: "bori[vw]a?li|borivl?i", pincodes: { "400091": "West", "400092": "West", "400103": "West", "400066": "East" } },
];

/** Rank for everything outside the priority areas. */
export const OTHER_RANK = 99;

/** `\b(<pattern>)`: the area name must start a word ("Malad", not "Nirmalad"). */
const wordStart = (pattern: string) => String.raw`\b(` + pattern + ")";
const RX = PRIORITY_AREAS.map((a) => ({ a, re: new RegExp(wordStart(a.pattern), "i") }));

/** The first priority area named in `text` (in priority order), or null. */
export function areaInText(text: string | null | undefined): PriorityArea | null {
  if (!text) return null;
  for (const { a, re } of RX) if (re.test(text)) return a;
  return null;
}

/** The priority area of a pincode, with its East/West side, or null. */
export function areaOfPincode(pincode: string | null | undefined): { area: PriorityArea; side: "East" | "West" } | null {
  if (!pincode) return null;
  for (const a of PRIORITY_AREAS) {
    const side = a.pincodes[String(pincode).trim()];
    if (side) return { area: a, side };
  }
  return null;
}

export type AreaSignals = { addressText?: string | null; pincode?: string | null; name?: string | null };

/** 1 (Malad) … 6 (Borivali), else OTHER_RANK. Mirrors `areaRankSql`. */
export function areaRankOf(s: AreaSignals): number {
  return areaInText(s.addressText)?.rank ?? areaOfPincode(s.pincode)?.area.rank ?? areaInText(s.name)?.rank ?? OTHER_RANK;
}

/**
 * SQL for the same rank, as `{ sql, params }`. The patterns go in as bound parameters (they contain `?`, which the
 * mysql2 client would otherwise treat as placeholders). `addressExpr` / `pincodeExpr` / `nameExpr` are trusted
 * column expressions, never user input. Text is lower-cased, so matching does not depend on the collation.
 */
export function areaRankSql(addressExpr: string, pincodeExpr: string, nameExpr: string): { sql: string; params: string[] } {
  const any = wordStart(PRIORITY_AREAS.map((a) => a.pattern).join("|"));
  const params: string[] = [];
  const each = (expr: string) =>
    PRIORITY_AREAS.map((a) => {
      params.push(wordStart(a.pattern));
      return `WHEN ${expr} REGEXP ? THEN ${a.rank}`;
    }).join(" ");
  const addr = `LOWER(COALESCE(${addressExpr}, ''))`;
  const name = `LOWER(COALESCE(${nameExpr}, ''))`;
  // One combined regex per signal first (cheap rejection for the ~90 % of rows outside the areas), then the
  // per-area regexes only for rows that matched, so the priority order is kept.
  params.push(any);
  const addrCase = `WHEN ${addr} <> '' AND ${addr} REGEXP ? THEN (CASE ${each(addr)} ELSE ${OTHER_RANK} END)`;
  const pins = PRIORITY_AREAS.map((a) => `WHEN ${pincodeExpr} IN (${Object.keys(a.pincodes).map((p) => `'${p}'`).join(",")}) THEN ${a.rank}`).join(" ");
  params.push(any);
  const nameCase = `WHEN ${name} REGEXP ? THEN (CASE ${each(name)} ELSE ${OTHER_RANK} END)`;
  return { sql: `(CASE ${addrCase} ${pins} ${nameCase} ELSE ${OTHER_RANK} END)`, params };
}
