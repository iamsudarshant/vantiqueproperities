/**
 * Match legal list records (IBBI etc.) to our promoters. Pure; unit-tested in match.test.ts.
 *
 * Publishable (auto-accepted) matches — exact only:
 *   1. CIN/LLPIN printed on the record equals a CIN/LLPIN we hold for the promoter ......... cin, 0.9
 *   2. Exact normalised legal name (entities/normalise.ts key), and both names are a registered
 *      company/LLP form (ROC names are unique by law) ........................................ legal_name, 0.7
 *
 * Review queue only (never published until an editor approves):
 *   - same name core but a different legal form ("ABC LIMITED" vs "ABC PRIVATE LIMITED", "ABC LLP")
 *   - same core after folding plurals / INFRASTRUCTURE→INFRA ("ABC DEVELOPER" vs "ABC DEVELOPERS")
 *   - a former name ("formerly known as …") that equals a promoter's current name
 *   - an exact name whose promoter is typed individual/society/trust/government, or whose CIN differs
 *
 * Anything else is no match. Similar-looking names (SAI vs SAM, extra words) never produce a candidate.
 * A record is attached to a promoter, never directly to a project: the project page shows it as a record about
 * the project's promoter.
 */
import { normalisePromoterName, nameKey } from "@/lib/entities/normalise";

export type DevRef = { id: number; legalName: string; cins: string[]; promoterType: string | null };

export type RecordRef = { id: number; subjectName: string; nameKey: string; cin: string | null };

export type MatchKind = "cin" | "legal_name" | "review";

export type LegalMatch = { recordId: number; developerId: number; kind: MatchKind; confidence: number; note: string };

export const MATCH_CONFIDENCE: Record<MatchKind, number> = { cin: 0.9, legal_name: 0.7, review: 0.4 };
/** litigation.match_method for each kind (enum in migration 011). */
export const MATCH_METHOD: Record<MatchKind, "cin_or_name_address" | "legal_name" | "fuzzy_name"> = {
  cin: "cin_or_name_address",
  legal_name: "legal_name",
  review: "fuzzy_name",
};

const SUFFIXES: [RegExp, string][] = [
  [/PRIVATELIMITED$/, "PVT"],
  [/LIMITED$/, "LTD"],
  [/LLP$/, "LLP"],
];

/** Split a name key into its core and legal form ("ABCREALTYPRIVATELIMITED" → { core: "ABCREALTY", form: "PVT" }). */
export function splitForm(key: string): { core: string; form: string | null } {
  for (const [re, form] of SUFFIXES) if (re.test(key)) return { core: key.replace(re, ""), form };
  return { core: key, form: null };
}

const NON_ENTITY_TYPES = new Set(["individual", "society", "trust", "government", "proprietorship"]);

/** Looser core for review candidates: words singularised, INFRASTRUCTURE → INFRA, "AND" dropped. */
export function looseCore(name: string): string {
  const n = normalisePromoterName(name).name.replace(/\b(PRIVATE LIMITED|LIMITED|LLP)\b/g, " ");
  const words = n.split(/\s+/).filter(Boolean).filter((w) => w !== "AND" && w !== "THE")
    .map((w) => (w === "INFRASTRUCTURE" || w === "INFRASTRUCTURES" ? "INFRA" : w))
    .map((w) => (w.length > 4 && w.endsWith("IES") ? `${w.slice(0, -3)}Y` : w.length > 4 && w.endsWith("S") && !w.endsWith("SS") ? w.slice(0, -1) : w));
  return nameKey(words.join(" "));
}

export type DevIndex = {
  byKey: Map<string, DevRef[]>;
  byCin: Map<string, DevRef[]>;
  byCore: Map<string, DevRef[]>;
  byLoose: Map<string, DevRef[]>;
};

const push = <K, V>(m: Map<K, V[]>, k: K, v: V) => {
  const a = m.get(k);
  if (a) a.push(v);
  else m.set(k, [v]);
};

/** Minimum core length for any review candidate (avoids "AB LIMITED" vs "AB LLP" noise). */
export const MIN_CORE = 6;

export function buildDevIndex(devs: DevRef[]): DevIndex {
  const idx: DevIndex = { byKey: new Map(), byCin: new Map(), byCore: new Map(), byLoose: new Map() };
  for (const d of devs) {
    const key = normalisePromoterName(d.legalName).key;
    if (!key) continue;
    push(idx.byKey, key, d);
    for (const c of d.cins) push(idx.byCin, c.toUpperCase(), d);
    const { core, form } = splitForm(key);
    if (form && core.length >= MIN_CORE) push(idx.byCore, core, d);
    const lc = looseCore(d.legalName);
    if (form && lc.length >= MIN_CORE) push(idx.byLoose, lc, d);
  }
  return idx;
}

/** All matches of one record. Exact matches win; review candidates are produced only when there is no exact match. */
export function matchRecord(rec: RecordRef, idx: DevIndex): LegalMatch[] {
  const out = new Map<number, LegalMatch>();
  const add = (d: DevRef, kind: MatchKind, note: string) => {
    const prev = out.get(d.id);
    if (prev && MATCH_CONFIDENCE[prev.kind] >= MATCH_CONFIDENCE[kind]) return;
    out.set(d.id, { recordId: rec.id, developerId: d.id, kind, confidence: MATCH_CONFIDENCE[kind], note });
  };
  const cin = rec.cin?.trim().toUpperCase() || null;

  // 1. CIN / LLPIN.
  if (cin) for (const d of idx.byCin.get(cin) ?? []) add(d, "cin", `CIN/LLPIN ${cin} on the record equals the promoter's`);

  // 2. Exact normalised legal name.
  const parsed = normalisePromoterName(rec.subjectName);
  const key = rec.nameKey || parsed.key;
  const { form } = splitForm(key);
  for (const d of idx.byKey.get(key) ?? []) {
    if (out.has(d.id)) continue;
    if (cin && d.cins.length && !d.cins.map((c) => c.toUpperCase()).includes(cin)) {
      add(d, "review", `same name, but the record's CIN ${cin} differs from ours (${d.cins.join(", ")})`);
    } else if (!form) {
      add(d, "review", "same name, but not a company/LLP name (not unique by law)");
    } else if (d.promoterType && NON_ENTITY_TYPES.has(d.promoterType)) {
      add(d, "review", `same name, but our promoter is typed '${d.promoterType}'`);
    } else {
      add(d, "legal_name", "exact legal name after normalisation (company/LLP)");
    }
  }
  if ([...out.values()].some((m) => m.kind !== "review")) return [...out.values()];

  // 3. Review candidates (never published without approval).
  for (const f of parsed.formerNames) for (const d of idx.byKey.get(f.key) ?? []) add(d, "review", `the record's former name "${f.name}" equals this promoter's name`);
  const { core } = splitForm(key);
  if (form && core.length >= MIN_CORE) {
    for (const d of idx.byCore.get(core) ?? []) if (normalisePromoterName(d.legalName).key !== key) add(d, "review", "same name with a different legal form (e.g. Limited vs Private Limited / LLP)");
  }
  const lc = looseCore(rec.subjectName);
  if (lc.length >= MIN_CORE) {
    for (const d of idx.byLoose.get(lc) ?? []) if (normalisePromoterName(d.legalName).key !== key) add(d, "review", "same name apart from plural/abbreviated words");
  }
  return [...out.values()];
}
