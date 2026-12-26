/**
 * Agent C (Entity Resolver): clustering. Pure, deterministic, no I/O.
 *
 * Two levels:
 *   1. Legal entities (the spec's promoter_id): spelling variants of one legal person.
 *      Evidence, in this order: exact normalised legal name → former name → shared CIN/LLPIN → shared full PAN.
 *   2. Builder groups: legal entities linked by a shared registered address or a shared current director (DIN).
 *
 * Developer rows are never merged or deleted. Every developer row with a partner becomes a member of
 * exactly one group, and the group records the evidence edges that joined it.
 * A link is created only from evidence present in the input. A director's name alone never links anything:
 * director evidence is keyed by DIN.
 */
import { cleanId, identifierKind, inferPromoterType, isFullPan, isValidDin, normaliseAddress, normalisePromoterName } from "./normalise";

export type PromoterInput = {
  id: number;
  legalName: string;
  /** CIN or LLPIN from developers.cin_or_llpin. */
  cinOrLlpin?: string | null;
  /** Further CIN/LLPIN/PAN claims for this row (promoter_identifiers). */
  identifiers?: { kind: "cin" | "llpin" | "pan"; value: string }[];
  pan?: string | null;
  registeredAddress?: string | null;
  /** Current directors only (ceased_on IS NULL). Invalid DINs are ignored. */
  directorDins?: string[];
  /** Registrations count, used to pick a display name. */
  projects?: number;
};

export type EvidenceType = "exact_normalised_name" | "former_name" | "shared_cin" | "shared_pan" | "shared_address" | `shared_director:${string}`;

export type EvidenceEdge = {
  type: EvidenceType;
  /** The shared value: normalised name key, CIN, PAN, normalised address or DIN. */
  value: string;
  developerIds: number[];
  /** 0–1 strength of this link. */
  confidence: number;
};

export type LegalEntity = {
  /** Stable key: "cin:<CIN>" when any member has one, else "name:<key>" of the representative. */
  key: string;
  canonicalName: string;
  memberIds: number[];
  evidence: EvidenceEdge[];
};

export type GroupKind = "legal_entity" | "builder_group";

export type ResolvedGroup = {
  kind: GroupKind;
  /** Developer id whose name labels the group (most registrations, then lowest id). */
  representativeId: number;
  name: string;
  memberIds: number[];
  entityKeys: string[];
  evidence: EvidenceEdge[];
  /** 0–1: the weakest evidence type in the group. */
  confidence: number;
};

export type ClusterOptions = {
  /** An address shared by more than this many legal entities is treated as a service address (CA office, etc.) and not linked. */
  maxAddressFanout?: number;
  /** A DIN shared by more than this many legal entities is treated as a professional/nominee director and not linked. */
  maxDirectorFanout?: number;
};

export type ClusterStats = {
  developers: number;
  legalEntities: number;
  groups: number;
  groupsByKind: Record<GroupKind, number>;
  developersInGroups: number;
  edgesByEvidence: Record<string, number>;
  skipped: { address_fanout: number; director_fanout: number; empty_name: number };
};

export const EVIDENCE_CONFIDENCE: Record<string, number> = {
  shared_cin: 1,
  // Company and LLP names are unique by law (ROC name approval), so an exact match is strong.
  exact_normalised_name: 0.95,
  // Partnership / proprietorship names are not registered centrally: "SAI DEVELOPERS" may be two firms.
  exact_normalised_name_unregistered: 0.6,
  former_name: 0.9,
  shared_pan: 0.9,
  shared_director: 0.8,
  shared_address: 0.7,
};
export const evidenceFamily = (t: string) => (t.startsWith("shared_director:") ? "shared_director" : t);

class UnionFind {
  private parent = new Map<number, number>();
  find(x: number): number {
    let p = this.parent.get(x) ?? x;
    if (p === x) return x;
    p = this.find(p);
    this.parent.set(x, p);
    return p;
  }
  /** Returns true when two different sets were joined. */
  union(a: number, b: number): boolean {
    const ra = this.find(a), rb = this.find(b);
    if (ra === rb) return false;
    // Lower id becomes the root so results are deterministic.
    if (ra < rb) this.parent.set(rb, ra);
    else this.parent.set(ra, rb);
    return true;
  }
}

/** Bucket ids by a key; return buckets with ≥ 2 distinct ids, sorted by key. */
function buckets(pairs: [string, number][]): [string, number[]][] {
  const m = new Map<string, Set<number>>();
  for (const [k, id] of pairs) {
    if (!k) continue;
    if (!m.has(k)) m.set(k, new Set());
    m.get(k)!.add(id);
  }
  return [...m.entries()]
    .filter(([, s]) => s.size > 1)
    .map(([k, s]) => [k, [...s].sort((a, b) => a - b)] as [string, number[]])
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
}

function link(uf: UnionFind, ids: number[]): boolean {
  let joined = false;
  for (let i = 1; i < ids.length; i++) joined = uf.union(ids[0], ids[i]) || joined;
  return joined;
}

function components(ids: number[], uf: UnionFind): Map<number, number[]> {
  const m = new Map<number, number[]>();
  for (const id of ids) {
    const r = uf.find(id);
    if (!m.has(r)) m.set(r, []);
    m.get(r)!.push(id);
  }
  for (const v of m.values()) v.sort((a, b) => a - b);
  return m;
}

export function resolveEntities(input: PromoterInput[], opts: ClusterOptions = {}) {
  const maxAddr = opts.maxAddressFanout ?? 10;
  const maxDir = opts.maxDirectorFanout ?? 30;
  const byId = new Map(input.map((p) => [p.id, p]));
  const norm = new Map(input.map((p) => [p.id, normalisePromoterName(p.legalName)]));
  const ids = [...byId.keys()].sort((a, b) => a - b);
  const stats: ClusterStats = {
    developers: ids.length, legalEntities: 0, groups: 0, groupsByKind: { legal_entity: 0, builder_group: 0 }, developersInGroups: 0,
    edgesByEvidence: {}, skipped: { address_fanout: 0, director_fanout: 0, empty_name: 0 },
  };
  const edges: EvidenceEdge[] = [];
  const record = (type: EvidenceType, value: string, developerIds: number[], confidence = EVIDENCE_CONFIDENCE[evidenceFamily(type)] ?? 0.5) => {
    edges.push({ type, value, developerIds, confidence });
    const fam = evidenceFamily(type);
    stats.edgesByEvidence[fam] = (stats.edgesByEvidence[fam] ?? 0) + 1;
  };

  /* ---- Level 1: legal entities ---- */
  const uf1 = new UnionFind();
  for (const id of ids) if (!norm.get(id)!.key) stats.skipped.empty_name++;

  // 1. Exact normalised legal name.
  for (const [key, members] of buckets(ids.map((id) => [norm.get(id)!.key, id]))) {
    link(uf1, members);
    const t = inferPromoterType(norm.get(members[0])!.name);
    const registered = t === "company" || t === "llp";
    record("exact_normalised_name", key, members, EVIDENCE_CONFIDENCE[registered ? "exact_normalised_name" : "exact_normalised_name_unregistered"]);
  }
  // 1b. A "(formerly known as …)" name equal to another row's current name.
  const currentByKey = new Map<string, number[]>();
  for (const id of ids) {
    const k = norm.get(id)!.key;
    if (!k) continue;
    if (!currentByKey.has(k)) currentByKey.set(k, []);
    currentByKey.get(k)!.push(id);
  }
  for (const id of ids) {
    for (const f of norm.get(id)!.formerNames) {
      const others = (currentByKey.get(f.key) ?? []).filter((o) => o !== id);
      if (!others.length) continue;
      const members = [id, ...others].sort((a, b) => a - b);
      if (link(uf1, members)) record("former_name", f.key, members);
    }
  }
  // 2. Shared CIN/LLPIN, then shared full PAN.
  const idPairs = (kind: "cin" | "pan"): [string, number][] => {
    const out: [string, number][] = [];
    for (const p of input) {
      const vals = new Set<string>();
      if (kind === "cin") {
        if (identifierKind(p.cinOrLlpin)) vals.add(cleanId(p.cinOrLlpin));
        for (const i of p.identifiers ?? []) if ((i.kind === "cin" || i.kind === "llpin") && identifierKind(i.value)) vals.add(cleanId(i.value));
      } else {
        if (isFullPan(p.pan)) vals.add(cleanId(p.pan));
        for (const i of p.identifiers ?? []) if (i.kind === "pan" && isFullPan(i.value)) vals.add(cleanId(i.value));
      }
      for (const v of vals) out.push([v, p.id]);
    }
    return out;
  };
  for (const [cin, members] of buckets(idPairs("cin"))) if (link(uf1, members)) record("shared_cin", cin, members);
  for (const [pan, members] of buckets(idPairs("pan"))) if (link(uf1, members)) record("shared_pan", pan, members);

  const entityComps = components(ids, uf1);
  const entityOf = new Map<number, number>(); // developer id → entity root
  for (const [root, members] of entityComps) for (const m of members) entityOf.set(m, root);

  const pickRep = (members: number[]) =>
    [...members].sort((a, b) => (byId.get(b)!.projects ?? 0) - (byId.get(a)!.projects ?? 0) || a - b)[0];

  const entities = new Map<number, LegalEntity>();
  for (const [root, members] of entityComps) {
    const rep = pickRep(members);
    const cin = members.map((m) => byId.get(m)!.cinOrLlpin).find((c) => identifierKind(c));
    entities.set(root, {
      key: cin ? `cin:${cleanId(cin)}` : `name:${norm.get(rep)!.key || `id${rep}`}`,
      canonicalName: norm.get(rep)!.name || byId.get(rep)!.legalName.trim(),
      memberIds: members,
      evidence: edges.filter((e) => e.developerIds.some((d) => entityOf.get(d) === root)),
    });
  }
  stats.legalEntities = entities.size;

  /* ---- Level 2: builder groups over legal entities ---- */
  const uf2 = new UnionFind();
  const entityPairs = (valuesOf: (p: PromoterInput) => string[]) => {
    const out: [string, number][] = [];
    for (const p of input) for (const v of new Set(valuesOf(p))) out.push([v, entityOf.get(p.id)!]);
    return out;
  };
  const devsOfEntities = (roots: number[]) => roots.flatMap((r) => entityComps.get(r)!);

  for (const [addr, roots] of buckets(entityPairs((p) => {
    const a = normaliseAddress(p.registeredAddress);
    return a ? [a] : [];
  }))) {
    if (roots.length > maxAddr) {
      stats.skipped.address_fanout++;
      continue;
    }
    if (link(uf2, roots)) record("shared_address", addr, devsOfEntities(roots).sort((a, b) => a - b));
  }
  for (const [din, roots] of buckets(entityPairs((p) => (p.directorDins ?? []).map((d) => d.trim()).filter(isValidDin)))) {
    if (roots.length > maxDir) {
      stats.skipped.director_fanout++;
      continue;
    }
    if (link(uf2, roots)) record(`shared_director:${din}`, din, devsOfEntities(roots).sort((a, b) => a - b));
  }

  const groupComps = components([...entities.keys()], uf2);
  const groups: ResolvedGroup[] = [];
  for (const [, roots] of groupComps) {
    const memberIds = devsOfEntities(roots).sort((a, b) => a - b);
    if (memberIds.length < 2) continue;
    const memberSet = new Set(memberIds);
    const evidence = edges.filter((e) => e.developerIds.some((d) => memberSet.has(d)));
    const rep = pickRep(memberIds);
    const conf = Math.min(...evidence.map((e) => e.confidence));
    const kind: GroupKind = roots.length > 1 ? "builder_group" : "legal_entity";
    groups.push({
      kind,
      representativeId: rep,
      name: entities.get(entityOf.get(rep)!)!.canonicalName,
      memberIds,
      entityKeys: roots.map((r) => entities.get(r)!.key).sort(),
      evidence,
      confidence: Number.isFinite(conf) ? conf : 0.5,
    });
    stats.groupsByKind[kind]++;
    stats.developersInGroups += memberIds.length;
  }
  groups.sort((a, b) => a.memberIds[0] - b.memberIds[0]);
  stats.groups = groups.length;

  return { entities: [...entities.values()], entityKeyOf: (id: number) => entities.get(entityOf.get(id)!)!.key, groups, stats, normalised: norm };
}

/** JSON stored in developer_groups.linking_evidence_json. */
export function evidenceJson(g: ResolvedGroup, runId: number | null) {
  return {
    method: "entity_resolver",
    run_id: runId,
    kind: g.kind,
    confidence: g.confidence,
    evidence: g.evidence.map((e) => ({ type: e.type, value: e.value, confidence: e.confidence, developer_ids: e.developerIds })),
  };
}
