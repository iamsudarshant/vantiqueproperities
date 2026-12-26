/**
 * Litigation matching (Agent E), pure. Confidence rules exactly as in the spec
 * (prompt/rera_enrichment_multi_agent_prompt.md, Phase 4):
 *
 *   MahaRERA complaint / appeal matched by RERA number ............ 1.0  (rera_no)
 *   exact CIN, or exact legal name + matching registered address .. 0.9  (cin_or_name_address)
 *   exact legal name only ......................................... 0.7  (legal_name)
 *   fuzzy name, Jaro–Winkler ≥ 0.92 ............................... 0.4  (fuzzy_name) → manual review
 *
 * Rows below 0.7 are stored with review_status = 'pending' and stay out of any public view until an editor accepts them.
 *
 * Person names: a director's name is only ever used together with the company name. A row whose promoter name is a
 * person (a known director, or a name with no organisation word) is never auto-accepted: a known director's name alone
 * is rejected outright; any other person-like name is capped at 0.4 and sent to review.
 */
import { addressesMatch, jaroWinkler, looksLikeOrganisation, normCompany, normPerson } from "./similarity";

export const FORUMS = ["maharera_complaint", "maharera_appeal", "ecourts_district", "high_court", "nclt", "ibbi", "consumer_commission"] as const;
export type Forum = (typeof FORUMS)[number];
export const MAHARERA_FORUMS: ReadonlySet<Forum> = new Set(["maharera_complaint", "maharera_appeal"]);

export type MatchMethod = "rera_no" | "cin_or_name_address" | "legal_name" | "fuzzy_name" | "manual";

export const CONFIDENCE: Record<Exclude<MatchMethod, "manual">, number> = {
  rera_no: 1.0,
  cin_or_name_address: 0.9,
  legal_name: 0.7,
  fuzzy_name: 0.4,
};
/** Matches below this go to the manual review queue. */
export const REVIEW_THRESHOLD = 0.7;
/** Minimum Jaro–Winkler similarity for a fuzzy name candidate. */
export const FUZZY_MIN = 0.92;

const FORUM_ALIASES: Record<string, Forum> = {
  maharera: "maharera_complaint", maharera_complaint: "maharera_complaint", rera_complaint: "maharera_complaint", complaint: "maharera_complaint",
  maharera_appeal: "maharera_appeal", appellate_tribunal: "maharera_appeal", rera_appeal: "maharera_appeal", maharera_appellate_tribunal: "maharera_appeal",
  ecourts: "ecourts_district", ecourts_district: "ecourts_district", district_court: "ecourts_district", civil_court: "ecourts_district",
  high_court: "high_court", bombay_high_court: "high_court", bombay_hc: "high_court", hc: "high_court",
  nclt: "nclt", nclat: "nclt", ibbi: "ibbi",
  consumer_commission: "consumer_commission", consumer: "consumer_commission", ncdrc: "consumer_commission", scdrc: "consumer_commission",
  dcdrc: "consumer_commission", consumer_forum: "consumer_commission",
};

/** Map a forum cell ("Bombay High Court", "NCDRC", "maharera_complaint") to the forum enum; null when unknown. */
export function parseForum(s: string | null | undefined): Forum | null {
  const k = (s ?? "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  return FORUM_ALIASES[k] ?? null;
}

export type RegistrationRef = { reraId: string; developerId: number | null };
export type DeveloperRef = {
  id: number;
  legalName: string;
  cin: string | null;
  registeredAddress: string | null;
  promoterType: string | null;
  /** Director names (public regulatory data). Used only as corroboration next to a company match. */
  directors: string[];
};

export type MatchIndex = {
  registrations: Map<string, RegistrationRef>;
  developers: DeveloperRef[];
  byNorm: Map<string, DeveloperRef[]>;
  byCin: Map<string, DeveloperRef>;
  byId: Map<number, DeveloperRef>;
  /** Normalised names of every known director. */
  directorNames: Set<string>;
};

export function buildMatchIndex(registrations: RegistrationRef[], developers: DeveloperRef[]): MatchIndex {
  const byNorm = new Map<string, DeveloperRef[]>();
  const byCin = new Map<string, DeveloperRef>();
  const byId = new Map<number, DeveloperRef>();
  const directorNames = new Set<string>();
  for (const d of developers) {
    const k = normCompany(d.legalName);
    if (k) byNorm.set(k, [...(byNorm.get(k) ?? []), d]);
    if (d.cin) byCin.set(d.cin.trim().toUpperCase(), d);
    byId.set(d.id, d);
    for (const n of d.directors) {
      const p = normPerson(n);
      if (p) directorNames.add(p);
    }
  }
  return { registrations: new Map(registrations.map((r) => [r.reraId, r])), developers, byNorm, byCin, byId, directorNames };
}

export type LitigationInput = {
  forum: Forum;
  reraId: string | null;
  promoterName: string | null;
  cin: string | null;
  address: string | null;
  parties: string | null;
};

export type LitigationMatch =
  | {
      matched: true;
      reraId: string | null;
      developerId: number | null;
      method: Exclude<MatchMethod, "manual">;
      confidence: number;
      reviewStatus: "pending" | "accepted";
      notes: string[];
    }
  | { matched: false; reason: string; notes: string[] };

/** Cheap upper bound filter: Jaro–Winkler ≥ 0.92 needs a length ratio of at least ~0.6. */
function lengthCompatible(a: string, b: string): boolean {
  const r = Math.min(a.length, b.length) / Math.max(a.length, b.length);
  return r >= 0.6;
}

/** Best fuzzy candidate by Jaro–Winkler on normalised names (≥ FUZZY_MIN), or null. */
export function bestFuzzy(norm: string, developers: DeveloperRef[]): { dev: DeveloperRef; score: number } | null {
  let best: { dev: DeveloperRef; score: number } | null = null;
  for (const d of developers) {
    const k = normCompany(d.legalName);
    if (!k || !lengthCompatible(norm, k)) continue;
    const s = jaroWinkler(norm, k);
    if (s >= FUZZY_MIN && (!best || s > best.score)) best = { dev: d, score: s };
  }
  return best;
}

function finish(
  dev: DeveloperRef,
  method: Exclude<MatchMethod, "manual" | "rera_no">,
  input: LitigationInput,
  index: MatchIndex,
  notes: string[],
  personLike: boolean,
): LitigationMatch {
  let m = method;
  if (personLike && m !== "fuzzy_name") {
    m = "fuzzy_name";
    notes.push("promoter name looks like a person's name: capped at 0.4 and sent to review");
  }
  if (dev.promoterType === "individual" && m !== "fuzzy_name") {
    m = "fuzzy_name";
    notes.push("promoter is an individual: never auto-accepted on a name");
  }
  // Link the project too when the supplied RERA ID belongs to the matched promoter.
  const reg = input.reraId ? index.registrations.get(input.reraId) : undefined;
  const reraId = reg && reg.developerId === dev.id ? reg.reraId : null;
  if (input.reraId && !reraId) notes.push(`RERA ID ${input.reraId} not linked: it does not belong to the matched promoter`);
  if (input.parties && dev.directors.length) {
    const parties = normPerson(input.parties);
    const named = dev.directors.filter((n) => {
      const p = normPerson(n);
      return p.length >= 6 && parties.includes(p);
    });
    if (named.length) notes.push(`director(s) also named in parties (with the company): ${named.join(", ")}`);
  }
  const confidence = CONFIDENCE[m];
  return { matched: true, reraId, developerId: dev.id, method: m, confidence, reviewStatus: confidence < REVIEW_THRESHOLD ? "pending" : "accepted", notes };
}

/** Match one case row to a registration and/or promoter. Pure. */
export function matchLitigation(input: LitigationInput, index: MatchIndex): LitigationMatch {
  const notes: string[] = [];

  // 1. MahaRERA complaints / appeals by RERA number: exact, 1.0.
  if (input.reraId) {
    const reg = index.registrations.get(input.reraId);
    if (!reg) notes.push(`RERA ID ${input.reraId} is not in the registry`);
    else if (MAHARERA_FORUMS.has(input.forum)) {
      return { matched: true, reraId: reg.reraId, developerId: reg.developerId, method: "rera_no", confidence: CONFIDENCE.rera_no, reviewStatus: "accepted", notes };
    } else notes.push("a RERA ID alone matches only MahaRERA complaints/appeals; court cases are matched by promoter name or CIN");
  }

  // 2. CIN / LLPIN: exact identifier.
  const cin = input.cin?.trim().toUpperCase() || null;
  const norm = normCompany(input.promoterName);
  if (cin) {
    const dev = index.byCin.get(cin);
    if (dev) {
      if (norm && norm !== normCompany(dev.legalName) && jaroWinkler(norm, normCompany(dev.legalName)) < FUZZY_MIN) {
        notes.push(`CIN ${cin} matches ${dev.legalName} but the supplied name differs`);
        return finish(dev, "fuzzy_name", input, index, notes, false);
      }
      return finish(dev, "cin_or_name_address", input, index, notes, false);
    }
    notes.push(`CIN ${cin} not found among promoters`);
  }

  if (!norm) return { matched: false, reason: notes.length ? notes.join("; ") : "no RERA ID, CIN or promoter legal name to match on", notes };

  // 3. Person names: a director's name alone is never a hit.
  const personLike = !looksLikeOrganisation(norm);
  if (personLike && index.directorNames.has(normPerson(input.promoterName))) {
    return { matched: false, reason: "name is a company director's name; a person's name alone is never used as a litigation match", notes };
  }

  // 4. Exact legal name (+ address).
  const exact = index.byNorm.get(norm) ?? [];
  if (exact.length === 1) {
    const dev = exact[0];
    if (input.address && addressesMatch(input.address, dev.registeredAddress)) return finish(dev, "cin_or_name_address", input, index, notes, personLike);
    if (input.address && dev.registeredAddress) notes.push("address supplied but does not match the registered address");
    return finish(dev, "legal_name", input, index, notes, personLike);
  }
  if (exact.length > 1) {
    const byAddr = input.address ? exact.filter((d) => addressesMatch(input.address, d.registeredAddress)) : [];
    if (byAddr.length === 1) return finish(byAddr[0], "cin_or_name_address", input, index, notes, personLike);
    notes.push(`ambiguous: ${exact.length} promoters share this legal name`);
    return finish(exact[0], "fuzzy_name", input, index, notes, personLike);
  }

  // 5. Fuzzy name (Jaro–Winkler ≥ 0.92) → 0.4, manual review.
  const fz = bestFuzzy(norm, index.developers);
  if (fz) {
    notes.push(`fuzzy name match ${fz.score.toFixed(3)} with "${fz.dev.legalName}"`);
    return finish(fz.dev, "fuzzy_name", input, index, notes, personLike);
  }
  return { matched: false, reason: [...notes, "no promoter with this legal name (exact or similarity ≥ 0.92)"].join("; "), notes };
}
