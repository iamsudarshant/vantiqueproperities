/**
 * Pure page → project matching. A page's facts are attached to a project ONLY when:
 *  1. the page shows RERA ID(s) that exist in rera_registrations and they all belong to ONE project; or
 *  2. the page shows no RERA ID at all, and one of its names equals (after normalisation) the name of exactly
 *     one project of the developer(s) linked to this official site.
 * Everything else is discarded: listing pages with several projects, pages whose RERA IDs are unknown to the
 * registry (e.g. outside MMR), and ambiguous names.
 */
import type { ExtractedFact, PageExtract } from "./extract";

/** Upper-case alphanumerics only (same normalisation as the importer's normalizeKey). */
export function normName(s: string): string {
  return s.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

const MIN_NAME_KEY = 5;

export type MatchContext = {
  /** RERA ID → project id, for the RERA IDs found on the page that exist in the registry. */
  reraToProject: Map<string, number>;
  /** normName(project or registered name) → project ids, restricted to the site's linked developers. */
  developerProjectsByName: Map<string, number[]>;
  /** Site label (brand), stripped from the front of page names as a second candidate, e.g. "Oberoi". */
  siteLabel?: string | null;
};

export type PageMatch =
  | { ok: true; projectId: number; method: "rera_id"; reraIds: string[] }
  | { ok: true; projectId: number; method: "name_developer"; name: string }
  | { ok: false; reason: string };

function nameVariants(name: string, siteLabel: string | null | undefined): string[] {
  const out = [normName(name)];
  if (siteLabel) {
    const full = normName(siteLabel);
    const first = normName(siteLabel.trim().split(/\s+/)[0] ?? "");
    for (const prefix of [full, first]) {
      const n = normName(name);
      if (prefix.length >= 3 && n.startsWith(prefix) && n.length - prefix.length >= MIN_NAME_KEY) out.push(n.slice(prefix.length));
    }
  }
  return [...new Set(out)].filter((k) => k.length >= MIN_NAME_KEY);
}

export function matchPage(page: Pick<PageExtract, "reraIds" | "names">, ctx: MatchContext): PageMatch {
  if (page.reraIds.length > 0) {
    const known = page.reraIds.filter((id) => ctx.reraToProject.has(id));
    if (known.length === 0) return { ok: false, reason: `RERA ID(s) on page not in the MMR registry: ${page.reraIds.slice(0, 3).join(", ")}` };
    const projects = new Set(known.map((id) => ctx.reraToProject.get(id)!));
    if (projects.size > 1) return { ok: false, reason: `page lists ${projects.size} different registered projects` };
    return { ok: true, projectId: [...projects][0], method: "rera_id", reraIds: known };
  }
  const hits = new Map<number, string>();
  for (const name of page.names) {
    for (const key of nameVariants(name, ctx.siteLabel)) {
      const ids = ctx.developerProjectsByName.get(key) ?? [];
      if (ids.length > 1) return { ok: false, reason: `name "${name}" matches ${ids.length} projects of this developer` };
      if (ids.length === 1 && !hits.has(ids[0])) hits.set(ids[0], name);
    }
  }
  if (hits.size === 0) return { ok: false, reason: "no RERA ID and no exact project-name match for this developer" };
  if (hits.size > 1) return { ok: false, reason: `page names match ${hits.size} different projects` };
  const [[projectId, name]] = [...hits];
  return { ok: true, projectId, method: "name_developer", name };
}

export type CandidateFact = {
  kind: "address" | "configuration" | "price" | "location" | "rera_link";
  value: Record<string, unknown>;
  evidence: string;
};

/** Facts to queue for a matched page; a RERA match also yields a "rera_link" (this URL is the project's page). */
export function factsForMatch(
  match: Extract<PageMatch, { ok: true }>,
  facts: ExtractedFact[],
  url: string,
  reraEvidence: Record<string, string> = {},
): CandidateFact[] {
  const out: CandidateFact[] = facts.map((f) => ({ kind: f.kind, value: { ...f.value } as Record<string, unknown>, evidence: f.evidence }));
  if (match.method === "rera_id") {
    for (const reraId of match.reraIds) {
      out.push({ kind: "rera_link", value: { reraId, url }, evidence: reraEvidence[reraId] ?? reraId });
    }
  }
  return out;
}
