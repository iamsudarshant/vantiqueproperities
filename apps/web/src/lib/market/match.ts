/**
 * Pure page → project matching for market data (docs/MARKET_DATA.md):
 *  1. RERA number shown on the page → the project of that registration. All RERA IDs on the page that exist in the
 *     registry must belong to ONE project. If the page shows RERA IDs but none is known (e.g. outside MMR or newer
 *     than our snapshot), the page is skipped: no fallback to the name, the page is explicitly about another registration.
 *  2. No RERA number on the page → name + locality + developer, all three required (score ≥ 0.9), and exactly one
 *     candidate may pass. Everything else is skipped.
 */
import { normName } from "../enrich/match";

export const NAME_MATCH_THRESHOLD = 0.9;

export type MatchInput = { reraIds: string[]; name: string | null; developer: string | null; locality: string | null; pincode: string | null };

export type ProjectCandidate = {
  projectId: number;
  reraId: string;
  name: string;
  /** Promoter legal name and/or group name. */
  developer: string | null;
  /** Locality, taluka, district names and the address, joined. */
  place: string | null;
  pincode: string | null;
};

export type MarketMatch =
  | { ok: true; projectId: number; reraId: string; method: "rera_on_page"; score: 1 }
  | { ok: true; projectId: number; reraId: string; method: "name_locality_developer"; score: number }
  | { ok: false; reason: string };

export function matchByRera(reraIds: string[], known: Map<string, { projectId: number }>): MarketMatch | null {
  if (!reraIds.length) return null;
  const hits = reraIds.filter((r) => known.has(r));
  if (!hits.length) return { ok: false, reason: `RERA ${reraIds.join(", ")} not in the registry` };
  const projects = new Set(hits.map((r) => known.get(r)!.projectId));
  if (projects.size > 1) return { ok: false, reason: `RERA IDs belong to ${projects.size} different projects` };
  return { ok: true, projectId: [...projects][0], reraId: hits.sort()[0], method: "rera_on_page", score: 1 };
}

const DEV_STOP = new Set([
  "GROUP", "DEVELOPERS", "DEVELOPER", "REALTY", "REALTORS", "REAL", "ESTATE", "ESTATES", "PROPERTIES", "PROPERTY", "BUILDERS", "BUILDER",
  "CONSTRUCTIONS", "CONSTRUCTION", "INFRA", "INFRASTRUCTURE", "INFRASTRUCTURES", "PROJECTS", "LIFESPACES", "LIFESPACE", "HOMES", "HOUSING",
  "PVT", "PRIVATE", "LTD", "LIMITED", "LLP", "AND", "THE", "CO", "COMPANY", "CORPORATION", "ENTERPRISES", "VENTURES", "M", "S", "MS",
]);

export function devTokens(s: string | null | undefined): Set<string> {
  return new Set(
    (s ?? "").toUpperCase().replace(/&/g, " AND ").split(/[^A-Z0-9]+/).filter((t) => t.length >= 2 && !DEV_STOP.has(t)),
  );
}

const PLACE_STOP = new Set(["EAST", "WEST", "NORTH", "SOUTH", "ROAD", "MUMBAI", "MAHARASHTRA", "INDIA", "NEAR", "SECTOR", "THE"]);
function placeTokens(s: string | null | undefined): string[] {
  return (s ?? "").toUpperCase().split(/[^A-Z0-9]+/).filter((t) => t.length >= 3 && !PLACE_STOP.has(t));
}

/** 0.6 for an exact normalised name (≥ 5 chars), +0.2 locality/pincode agreement, +0.2 developer token overlap ≥ 50%. */
export function scoreCandidate(m: MatchInput, c: ProjectCandidate): number {
  const a = normName(m.name ?? "");
  if (a.length < 5 || a !== normName(c.name)) return 0;
  let score = 0.6;
  const pinOk = !!m.pincode && !!c.pincode && m.pincode === c.pincode;
  const place = placeTokens(m.locality);
  const candPlace = new Set(placeTokens(c.place));
  const placeOk = place.length > 0 && place.every((t) => candPlace.has(t));
  if (pinOk || placeOk) score += 0.2;
  const dm = devTokens(m.developer);
  const dc = devTokens(c.developer);
  if (dm.size && dc.size) {
    const inter = [...dm].filter((t) => dc.has(t)).length;
    if (inter / Math.min(dm.size, dc.size) >= 0.5) score += 0.2;
  }
  return Math.round(score * 100) / 100;
}

export function matchByName(m: MatchInput, candidates: ProjectCandidate[]): MarketMatch {
  if (normName(m.name ?? "").length < 5) return { ok: false, reason: "no usable project name on the page" };
  const scored = candidates.map((c) => ({ c, s: scoreCandidate(m, c) })).filter((x) => x.s >= NAME_MATCH_THRESHOLD);
  if (!scored.length) return { ok: false, reason: `no project matches name + locality + developer (≥ ${NAME_MATCH_THRESHOLD})` };
  const projects = new Set(scored.map((x) => x.c.projectId));
  if (projects.size > 1) return { ok: false, reason: `ambiguous: ${projects.size} projects match name + locality + developer` };
  const best = scored.sort((a, b) => b.s - a.s)[0];
  return { ok: true, projectId: best.c.projectId, reraId: best.c.reraId, method: "name_locality_developer", score: best.s };
}
