/**
 * Pure helpers for the map's developer badges and stacked (same-spot) projects.
 * No server or DOM imports: used by `mapPoints()` on the server and by MapView in the browser.
 */

// Words that do not identify a developer (legal forms, generic trade words).
const INITIALS_SKIP = new Set([
  "PRIVATE", "LIMITED", "LTD", "LLP", "PVT", "DEVELOPERS", "DEVELOPER", "BUILDERS", "BUILDER", "REALTY", "INFRA", "CONSTRUCTIONS",
  "CONSTRUCTION", "PROPERTIES", "GROUP", "AND", "THE", "M", "S", "MS",
]);
// Pure legal-form words: dropped even when nothing distinctive is left.
const LEGAL_FORMS = new Set(["PRIVATE", "LIMITED", "LTD", "LLP", "PVT", "AND", "THE", "M", "S", "MS", "CO", "COMPANY"]);

const words = (s: string) => s.toUpperCase().replace(/M\/S\.?/g, " ").split(/[^A-Z0-9]+/).filter(Boolean);

/**
 * Up to 2 uppercase initials for a developer's badge. Generic words are skipped; if a developer name has
 * only generic words, the initials still come from that name (never from a project, so every project of
 * one developer gets the same badge). Only a project with no developer at all uses its own name.
 */
export function developerInitials(developer: string | null, projectName: string): string {
  if (developer && developer.trim()) {
    const all = words(developer);
    const distinctive = all.filter((w) => !INITIALS_SKIP.has(w));
    const pick = distinctive.length ? distinctive : all.filter((w) => !LEGAL_FORMS.has(w));
    if (pick.length) return pick.slice(0, 2).map((w) => w[0]).join("");
  }
  return projectName.replace(/[^A-Za-z0-9]/g, "").slice(0, 2).toUpperCase();
}

/**
 * Canonical badge key: the entity-resolution group when the promoter belongs to one, else the promoter
 * (developers.id), else the project itself (no developer on record).
 */
export function badgeKey(groupId: number | null | undefined, developerId: number | null | undefined, projectId: number): string {
  if (groupId != null && Number(groupId) > 0) return `g:${Number(groupId)}`;
  if (developerId != null && Number(developerId) > 0) return `d:${Number(developerId)}`;
  return `p:${projectId}`;
}

export type BadgeRow = {
  projectId: number;
  developerId: number | null;
  groupId: number | null;
  developerName: string | null;
  groupName: string | null;
  projectName: string;
  /** Approved, public logo of the group (developer_groups.logo_media_id), as a URL we serve. */
  groupLogo: string | null;
  /** Approved, public logo of this promoter row (developers.logo_asset_id), as a URL we serve. */
  developerLogo: string | null;
};
export type Badge = { key: string; ini: string; logo: string | null };

/**
 * One badge per canonical developer: the same key always yields the same initials and logo, whichever
 * spelling variant (promoter row) a project is registered under.
 * - initials: from the group's name if grouped, else from the lowest-id promoter name in the key;
 * - logo: the group's approved logo, else the approved logo of the lowest-id promoter that has one.
 */
export function resolveBadges(rows: BadgeRow[]): Map<number, Badge> {
  type Acc = { name: string | null; nameDev: number; groupLogo: string | null; devLogo: string | null; devLogoId: number; fallbackProject: string };
  const byKey = new Map<string, Acc>();
  for (const r of rows) {
    const key = badgeKey(r.groupId, r.developerId, r.projectId);
    const devId = r.developerId ?? Number.MAX_SAFE_INTEGER;
    let a = byKey.get(key);
    if (!a) {
      a = { name: null, nameDev: Number.MAX_SAFE_INTEGER, groupLogo: null, devLogo: null, devLogoId: Number.MAX_SAFE_INTEGER, fallbackProject: r.projectName };
      byKey.set(key, a);
    }
    if (key.startsWith("g:") && r.groupName) a.name = r.groupName;
    else if (!(key.startsWith("g:") && a.name) && r.developerName && devId < a.nameDev) {
      a.name = r.developerName;
      a.nameDev = devId;
    }
    if (r.groupLogo && !a.groupLogo) a.groupLogo = r.groupLogo;
    if (r.developerLogo && devId < a.devLogoId) {
      a.devLogo = r.developerLogo;
      a.devLogoId = devId;
    }
  }
  const out = new Map<number, Badge>();
  for (const r of rows) {
    const key = badgeKey(r.groupId, r.developerId, r.projectId);
    const a = byKey.get(key)!;
    out.set(r.projectId, { key, ini: developerInitials(a.name, a.fallbackProject), logo: a.groupLogo ?? a.devLogo });
  }
  return out;
}

/** Only URLs we serve ourselves: same-origin paths, or the configured storage origin. Never third-party hosts. */
export function isSelfServed(url: string | null | undefined, allowedOrigins: string[] = []): url is string {
  if (!url) return false;
  if (url.startsWith("/") && !url.startsWith("//")) return true;
  try {
    return allowedOrigins.includes(new URL(url).origin);
  } catch {
    return false;
  }
}

// --- Stacked projects (identical or nearly identical coordinates) -------------------------------------

export type LngLat = [number, number];
/** ~1 m at MMR latitudes. */
export const SAME_SPOT_EPS = 1e-5;

export function sameSpot(a: LngLat, b: LngLat, eps = SAME_SPOT_EPS): boolean {
  return Math.abs(a[0] - b[0]) <= eps && Math.abs(a[1] - b[1]) <= eps;
}

type PointLike<P> = { geometry: { coordinates: number[] } | GeoJSON.Geometry; properties: P | null };
const coordsOf = (f: PointLike<unknown>): LngLat | null => {
  const g = f.geometry as { type?: string; coordinates?: unknown };
  const c = g?.coordinates;
  return Array.isArray(c) && typeof c[0] === "number" && typeof c[1] === "number" ? [c[0], c[1]] : null;
};

/** True when every feature sits on (nearly) the same spot as the first one. */
export function allSameSpot(features: Array<PointLike<unknown>>, eps = SAME_SPOT_EPS): boolean {
  const first = features[0] && coordsOf(features[0]);
  if (!first) return false;
  return features.every((f) => {
    const c = coordsOf(f);
    return c != null && sameSpot(first, c, eps);
  });
}

/**
 * The projects stacked at `at`: features on (nearly) the same spot, de-duplicated by id
 * (queryRenderedFeatures returns one hit per layer and tile), sorted by name.
 */
export function stackAt<P extends { id: number | string; name?: string }>(features: Array<PointLike<P>>, at: LngLat, eps = SAME_SPOT_EPS): P[] {
  const seen = new Map<string, P>();
  for (const f of features) {
    const c = coordsOf(f);
    const p = f.properties;
    if (!c || !p || !sameSpot(at, c, eps)) continue;
    const id = String(p.id);
    if (!seen.has(id)) seen.set(id, p);
  }
  return [...seen.values()].sort((a, b) => String(a.name ?? "").localeCompare(String(b.name ?? ""), "en", { numeric: true }) || String(a.id).localeCompare(String(b.id)));
}

/** Group key for exact-ish coordinate grouping (rounded to the same-spot tolerance). */
export function spotKey(c: LngLat, eps = SAME_SPOT_EPS): string {
  return `${Math.round(c[0] / eps)}:${Math.round(c[1] / eps)}`;
}

/** Number of projects sharing each feature's spot, and whether it is the first (head) of its stack. */
export function stackSizes(features: Array<PointLike<unknown>>, eps = SAME_SPOT_EPS): Array<{ size: number; head: boolean }> {
  const keys = features.map((f) => {
    const c = coordsOf(f);
    return c ? spotKey(c, eps) : null;
  });
  const counts = new Map<string, number>();
  for (const k of keys) if (k) counts.set(k, (counts.get(k) ?? 0) + 1);
  const seen = new Set<string>();
  return keys.map((k) => {
    if (!k) return { size: 1, head: true };
    const head = !seen.has(k);
    seen.add(k);
    return { size: counts.get(k) ?? 1, head };
  });
}

/**
 * Cluster representative score: clusters can only reduce numerically (max), so each point carries
 * weight * 1e6 + badgeIndex, where weight = how many shown projects share its badge. The max over a
 * cluster picks its most widespread developer; `% 1e6` recovers the badge index.
 */
export const REP_BASE = 1_000_000;
export function repScore(weight: number, badgeIndex: number): number {
  return Math.max(0, Math.floor(weight)) * REP_BASE + (badgeIndex % REP_BASE);
}
export function repIndex(score: number): number {
  return Math.round(score) % REP_BASE;
}
