import "server-only";
/**
 * Developer (brand) directory, brand pages and the project index (owner requests 2026-11-18).
 *
 * The public "developer" of a published project is, in order:
 *   1. its per-project override (project_developer_overrides, editor-made), else
 *   2. the brand its promoter is CONFIRMED in (brand_links.status = 'confirmed', link still active and matching the
 *      promoter's current developers.group_id), else
 *   3. the promoter (legal entity) itself.
 * Suggested (unconfirmed) brand links are never used on public pages.
 */
import { formatProjectAddress } from "./address";
import { areaInText } from "./area-rank";
import { query } from "./db";
import { areaRankOfKey, directorySortName, likeTerm, pickKnownFor, type DeveloperDirectoryParams, type KnownFor, type KnownForRow, type ProjectIndexParams } from "./directory-core";
import { STATUS_GROUPS } from "./filters";
import { displayName, isValidReraId } from "./format";
import { reraAddresses, type ProjectCard } from "./projects";

/** promoter id → confirmed brand group id (active link that matches the promoter's current group). */
export const CONFIRMED_BRAND_SQL = `(SELECT bl.developer_id, MAX(bl.group_id) gid
     FROM brand_links bl JOIN developers bd ON bd.id = bl.developer_id AND bd.group_id = bl.group_id
    WHERE bl.status = 'confirmed' AND bl.unlinked_at IS NULL GROUP BY bl.developer_id)`;

/** FROM clause: every project with its public owner (OW_GID = brand group, else the promoter p.developer_id). */
const OWNER_FROM = `projects p
  LEFT JOIN project_developer_overrides pdo ON pdo.project_id = p.id
  LEFT JOIN ${CONFIRMED_BRAND_SQL} cb ON cb.developer_id = p.developer_id
  LEFT JOIN developers pd ON pd.id = p.developer_id`;
const OW_GID = "COALESCE(pdo.group_id, cb.gid)";
const ACTIVE = "p.derived_status IN ('ongoing','ongoing_extended')";
const APPROVED_LOGO = "m.asset_type = 'logo' AND m.is_public = 1 AND m.display_approved = 1 AND m.storage_key IS NOT NULL";

export type DirectoryCard = {
  kind: "brand" | "promoter";
  id: number;
  slug: string;
  name: string;
  projects: number;
  active: number;
  /** Legal entities (promoters) whose projects are counted. */
  entities: number;
  logo: string | null;
  /** Set when the search matched one of the developer's projects (not its name). */
  matchedProject: { name: string; slug: string; more: number } | null;
  knownFor: KnownFor[];
  /** Projects in the selected priority area (when an area filter is set). */
  inArea: number | null;
};

type OwnerRow = {
  kind: "brand" | "promoter"; id: number; n: number; active: number; entities: number; areas: number[]; name: string; sort: string; slug: string;
  logoId: number | null;
};

/**
 * Per-owner aggregates for the whole directory (~14k rows), cached in this process for 60 s: the grouped query takes
 * ~0.3 s on 22k projects, too slow for every page view. Admin mapping changes call `clearDirectoryCache()`.
 */
let ownerCache: { at: number; rows: OwnerRow[] } | null = null;
// E2E specs seed the database directly (no admin action clears the cache), so the E2E server does not cache.
const OWNER_TTL_MS = Number(process.env.DIRECTORY_CACHE_TTL_MS ?? (process.env.E2E_SERVER_MODE ? 0 : 60_000));
export function clearDirectoryCache() {
  ownerCache = null;
  orderCache = null;
}

const ownerKey = (kind: string, id: number) => `${kind}:${id}`;

async function ownerRows(): Promise<OwnerRow[]> {
  if (ownerCache && Date.now() - ownerCache.at < OWNER_TTL_MS) return ownerCache.rows;
  const areaCols = [1, 2, 3, 4, 5, 6].map((r) => `SUM(p.area_rank = ${r}) a${r}`).join(", ");
  const rows = await query<{
    kind: "brand" | "promoter"; oid: number; n: number; active: number | null; entities: number; name: string | null; slug: string | null; logo_id: number | null;
    a1: number; a2: number; a3: number; a4: number; a5: number; a6: number;
  }>(
    `SELECT x.*, COALESCE(g.name, d.legal_name) name, COALESCE(g.slug, d.slug) slug, COALESCE(g.logo_media_id, d.logo_asset_id) logo_id
       FROM (SELECT IF(${OW_GID} IS NULL, 'promoter', 'brand') kind, COALESCE(${OW_GID}, p.developer_id) oid, COUNT(*) n,
                    SUM(${ACTIVE}) active, COUNT(DISTINCT p.developer_id) entities, ${areaCols}
               FROM ${OWNER_FROM}
              WHERE p.is_published = 1 AND (pdo.group_id IS NOT NULL OR p.developer_id IS NOT NULL)
              GROUP BY kind, oid) x
       LEFT JOIN developer_groups g ON x.kind = 'brand' AND g.id = x.oid
       LEFT JOIN developers d ON x.kind = 'promoter' AND d.id = x.oid`,
  );
  const out: OwnerRow[] = rows
    .filter((r) => r.name && r.slug)
    .map((r) => {
      const name = displayName(String(r.name));
      return {
        kind: r.kind, id: Number(r.oid), n: Number(r.n), active: Number(r.active ?? 0), entities: Number(r.entities),
        areas: [r.a1, r.a2, r.a3, r.a4, r.a5, r.a6].map((a) => Number(a ?? 0)), name, sort: directorySortName(name), slug: String(r.slug),
        logoId: r.logo_id == null ? null : Number(r.logo_id),
      };
    })
    .sort((a, b) => b.active - a.active || b.n - a.n || a.sort.localeCompare(b.sort) || a.id - b.id);
  ownerCache = { at: Date.now(), rows: out };
  return out;
}

type OwnerHit = { nameMatch: boolean; matchId: number | null; projectMatches: number };

/**
 * Owners matching a search: the developer's own name (brand name, or a promoter entity's legal name) or a project name,
 * with the best-matching project (active first, then most units).
 */
async function searchOwners(q: string): Promise<Map<string, OwnerHit>> {
  const like = likeTerm(q);
  // Step 1 (one scan, semi-joins): candidate projects - name match, promoter legal-name match, or brand-name match.
  const cand = await query<{ id: number }>(
    `SELECT p.id FROM projects p WHERE p.is_published = 1 AND (p.name LIKE ?
        OR p.developer_id IN (SELECT d1.id FROM developers d1 WHERE d1.legal_name LIKE ?)
        OR p.id IN (SELECT o1.project_id FROM project_developer_overrides o1 JOIN developer_groups g1 ON g1.id = o1.group_id WHERE g1.name LIKE ?)
        OR p.developer_id IN (SELECT bl.developer_id FROM brand_links bl JOIN developer_groups g2 ON g2.id = bl.group_id
                               WHERE bl.status = 'confirmed' AND bl.unlinked_at IS NULL AND g2.name LIKE ?))
      LIMIT 20000`,
    [like, like, like, like],
  );
  const out = new Map<string, OwnerHit>();
  if (!cand.length) return out;
  // Step 2: owners of just those projects (primary-key lookups).
  const ids = cand.map((r) => Number(r.id));
  const rows = await query<{ kind: string; oid: number; pm: number; em: number; gm: number | null; match_id: string | null }>(
    `SELECT IF(${OW_GID} IS NULL, 'promoter', 'brand') kind, COALESCE(${OW_GID}, p.developer_id) oid,
            SUM(p.name LIKE ?) pm, SUM(pd.legal_name LIKE ?) em, MAX(og.name LIKE ?) gm,
            SUBSTRING_INDEX(GROUP_CONCAT(IF(p.name LIKE ?, p.id, NULL) ORDER BY ${ACTIVE} DESC, p.total_units DESC SEPARATOR ','), ',', 1) match_id
       FROM ${OWNER_FROM} LEFT JOIN developer_groups og ON og.id = ${OW_GID}
      WHERE p.id IN (?) AND (p.name LIKE ? OR pd.legal_name LIKE ? OR og.name LIKE ?)
      GROUP BY kind, oid`,
    [like, like, like, like, ids, like, like, like],
  );
  for (const r of rows) {
    const matchId = Number(r.match_id);
    out.set(ownerKey(r.kind, Number(r.oid)), {
      // A brand also matches by the legal name of any of its promoter entities.
      nameMatch: Number(r.gm ?? 0) > 0 || Number(r.em) > 0,
      matchId: Number.isInteger(matchId) && matchId > 0 ? matchId : null,
      projectMatches: Number(r.pm ?? 0),
    });
  }
  return out;
}

/**
 * Developer directory: confirmed brands (all their promoter entities rolled up) and promoters in no confirmed brand.
 * Search matches the developer name, its promoter entities' legal names and its project names; filters: A–Z, area.
 */
export async function listDirectory(params: DeveloperDirectoryParams, pageSize = 30): Promise<{ items: DirectoryCard[]; total: number; page: number; pageSize: number }> {
  const all = await ownerRows();
  const rank = areaRankOfKey(params.area);
  const hits = params.q ? await searchOwners(params.q) : null;
  let list = all.filter((o) => {
    if (rank && !o.areas[rank - 1]) return false;
    if (params.letter === "#" ? /^[A-Z]/.test(o.sort) : params.letter && !o.sort.startsWith(params.letter)) return false;
    if (hits && !hits.has(ownerKey(o.kind, o.id))) return false;
    return true;
  });
  // When searching, developers whose own name matches come first (stable: keeps the active-first order).
  if (hits) {
    const named = (o: OwnerRow) => hits.get(ownerKey(o.kind, o.id))!.nameMatch;
    list = [...list.filter(named), ...list.filter((o) => !named(o))];
  }
  const page = params.page;
  const rows = list.slice((page - 1) * pageSize, page * pageSize);
  if (!rows.length) return { items: [], total: list.length, page, pageSize };

  const matchIds = rows.flatMap((r) => {
    const h = hits?.get(ownerKey(r.kind, r.id));
    return h && !h.nameMatch && h.matchId ? [h.matchId] : [];
  });
  const matched = matchIds.length
    ? await query<{ id: number; slug: string; name: string }>(`SELECT id, slug, name FROM projects WHERE id IN (${matchIds.map(() => "?").join(",")})`, matchIds)
    : [];
  const logoIds = rows.map((r) => r.logoId).filter((x): x is number => x != null);
  const logos = logoIds.length
    ? await query<{ id: number; storage_key: string }>(`SELECT m.id, m.storage_key FROM media_assets m WHERE m.id IN (${logoIds.map(() => "?").join(",")}) AND ${APPROVED_LOGO}`, logoIds)
    : [];
  const known = await knownForOf(rows.map((r) => ({ kind: r.kind, id: r.id })));
  const { publicUrl } = await import("./storage");
  return {
    total: list.length, page, pageSize,
    items: rows.map((r) => {
      const h = hits?.get(ownerKey(r.kind, r.id));
      const m = h && !h.nameMatch ? matched.find((x) => Number(x.id) === h.matchId) : undefined;
      const logo = logos.find((l) => Number(l.id) === r.logoId);
      return {
        kind: r.kind, id: r.id, slug: r.slug, name: r.name, projects: r.n, active: r.active, entities: r.entities,
        logo: logo ? publicUrl(logo.storage_key) : null,
        matchedProject: m ? { name: displayName(m.name), slug: m.slug, more: Math.max(0, (h?.projectMatches ?? 1) - 1) } : null,
        knownFor: known.get(ownerKey(r.kind, r.id)) ?? [],
        inArea: rank ? r.areas[rank - 1] : null,
      };
    }),
  };
}

/**
 * Index-friendly condition "project p belongs to brand ?": overridden to it, or a project of a confirmed member that
 * has no override elsewhere. Params: [groupId, groupId].
 */
const BRAND_PROJECTS = `(p.id IN (SELECT o1.project_id FROM project_developer_overrides o1 WHERE o1.group_id = ?)
  OR (p.developer_id IN (SELECT bl.developer_id FROM brand_links bl JOIN developers bd ON bd.id = bl.developer_id AND bd.group_id = bl.group_id
                          WHERE bl.group_id = ? AND bl.status = 'confirmed' AND bl.unlinked_at IS NULL)
      AND NOT EXISTS (SELECT 1 FROM project_developer_overrides o2 WHERE o2.project_id = p.id)))`;

/** "Known for": up to 3 flagship projects per owner (lib/directory-core pickKnownFor: units, then latest registration). */
export async function knownForOf(owners: Array<{ kind: "brand" | "promoter"; id: number }>): Promise<Map<string, KnownFor[]>> {
  const out = new Map<string, KnownFor[]>();
  const brandIds = owners.filter((o) => o.kind === "brand").map((o) => o.id);
  const promoterIds = owners.filter((o) => o.kind === "promoter").map((o) => o.id);
  const conds: string[] = [];
  const args: unknown[] = [];
  for (const b of brandIds) {
    conds.push(BRAND_PROJECTS);
    args.push(b, b);
  }
  if (promoterIds.length) {
    // A promoter owner is in no confirmed brand by definition; only its projects without an override count.
    conds.push(`(p.developer_id IN (${promoterIds.map(() => "?").join(",")}) AND pdo.group_id IS NULL)`);
    args.push(...promoterIds);
  }
  if (!conds.length) return out;
  const rows = await query<{ kind: string; oid: number; id: number; slug: string; name: string; total_units: number | null; last_reg: string | null }>(
    `SELECT IF(${OW_GID} IS NULL, 'promoter', 'brand') kind, COALESCE(${OW_GID}, p.developer_id) oid, p.id, p.slug, p.name, p.total_units,
            (SELECT DATE_FORMAT(MAX(rr.registration_date), '%Y-%m-%d') FROM rera_registrations rr WHERE rr.project_id = p.id) last_reg
       FROM projects p
       LEFT JOIN project_developer_overrides pdo ON pdo.project_id = p.id
       LEFT JOIN ${CONFIRMED_BRAND_SQL} cb ON cb.developer_id = p.developer_id
      WHERE p.is_published = 1 AND (${conds.join(" OR ")})`,
    args,
  );
  const by = new Map<string, KnownForRow[]>();
  for (const r of rows) {
    const k = `${r.kind}:${Number(r.oid)}`;
    if (!by.has(k)) by.set(k, []);
    by.get(k)!.push({ id: Number(r.id), slug: r.slug, name: displayName(r.name), units: r.total_units == null ? null : Number(r.total_units), lastReg: r.last_reg });
  }
  for (const [k, list] of by) out.set(k, pickKnownFor(list, 3));
  return out;
}

/** Public brand page: only brands with at least one confirmed member or project override (else null). */
export async function getBrand(slug: string) {
  const [g] = await query<{ id: number; name: string; slug: string; website: string | null; logo_key: string | null }>(
    `SELECT g.id, g.name, g.slug, g.website,
            (SELECT m.storage_key FROM media_assets m WHERE m.id = g.logo_media_id AND ${APPROVED_LOGO}) logo_key
       FROM developer_groups g JOIN brand_groups b ON b.group_id = g.id WHERE g.slug = ?`,
    [slug],
  );
  if (!g) return null;
  const gid = Number(g.id);
  const [stats] = await query<{ n: number; active: number | null; completed: number | null; lapsed: number | null; units: number | null; districts: string | null }>(
    `SELECT COUNT(*) n, SUM(${ACTIVE}) active, SUM(p.derived_status = 'completed') completed,
            SUM(p.derived_status IN ('lapsed','deregistered')) lapsed, SUM(p.total_units) units,
            GROUP_CONCAT(DISTINCT di.name ORDER BY di.sort_order SEPARATOR ', ') districts
       FROM projects p LEFT JOIN geo_areas di ON di.id = p.district_id
      WHERE p.is_published = 1 AND ${BRAND_PROJECTS}`,
    [gid, gid],
  );
  // Promoter entities whose published projects are counted here (confirmed members and override sources).
  const members = await query<{ id: number; slug: string; legal_name: string; n: number }>(
    `SELECT pd.id, pd.slug, pd.legal_name, COUNT(*) n FROM projects p JOIN developers pd ON pd.id = p.developer_id
      WHERE p.is_published = 1 AND ${BRAND_PROJECTS}
      GROUP BY pd.id, pd.slug, pd.legal_name ORDER BY n DESC, pd.legal_name`,
    [gid, gid],
  );
  if (!Number(stats?.n ?? 0)) return null;
  const known = await knownForOf([{ kind: "brand", id: gid }]);
  const { publicUrl } = await import("./storage");
  return {
    id: gid, slug: g.slug, name: displayName(g.name), website: g.website, logo: g.logo_key ? publicUrl(g.logo_key) : null,
    projects: Number(stats?.n ?? 0), active: Number(stats?.active ?? 0), completed: Number(stats?.completed ?? 0),
    lapsed: Number(stats?.lapsed ?? 0), units: stats?.units == null ? null : Number(stats.units), districts: stats?.districts ?? "",
    members: members.map((m) => ({ id: Number(m.id), slug: m.slug, name: displayName(m.legal_name), legalName: m.legal_name, projects: Number(m.n) })),
    knownFor: known.get(`brand:${gid}`) ?? [],
  };
}

/** The confirmed brand of a promoter (for its legal-entity page), or null. */
export async function confirmedBrandOfPromoter(developerId: number) {
  const [b] = await query<{ id: number; name: string; slug: string }>(
    `SELECT g.id, g.name, g.slug FROM ${CONFIRMED_BRAND_SQL} cb JOIN developer_groups g ON g.id = cb.gid WHERE cb.developer_id = ?`,
    [developerId],
  );
  if (!b) return null;
  const [s] = await query<{ n: number; entities: number }>(
    `SELECT COUNT(*) n, COUNT(DISTINCT p.developer_id) entities FROM projects p WHERE p.is_published = 1 AND ${BRAND_PROJECTS}`,
    [b.id, b.id],
  );
  return { id: Number(b.id), name: displayName(b.name), slug: b.slug, projects: Number(s?.n ?? 0), entities: Number(s?.entities ?? 0) };
}

/** Public brand of one project (override or confirmed link); null = the promoter itself is the developer. */
export async function publicBrandOfProject(projectId: number) {
  const [b] = await query<{ name: string; slug: string; via: "override" | "link" }>(
    `SELECT g.name, g.slug, IF(pdo.group_id IS NOT NULL, 'override', 'link') via
       FROM ${OWNER_FROM} JOIN developer_groups g ON g.id = ${OW_GID}
      WHERE p.id = ? AND p.is_published = 1`,
    [projectId],
  );
  return b ? { name: displayName(b.name), slug: b.slug, via: b.via } : null;
}

export type DirectoryProjectCard = ProjectCard & { brand: string | null; brandSlug: string | null };

type CardRow = {
  id: number; slug: string; name: string; status: string; project_type: string | null; developer: string | null; developer_slug: string | null;
  district: string | null; taluka: string | null; pincode: string | null; completion: string | null; total_units: number | null;
  location_status: ProjectCard["locationStatus"]; lat: string | null; lng: string | null; price_min_inr: number | null; price_confidence: string;
  address: string | null; location_accuracy_m: number | null; rera_ids: string | null; brand: string | null; brand_slug: string | null;
};

/** Cards (explore card shape + public brand) for the given ids, in that order. */
async function loadCards(ids: number[]): Promise<DirectoryProjectCard[]> {
  if (!ids.length) return [];
  const rows = await query<CardRow>(
    `SELECT p.id, p.slug, p.name, p.derived_status status, p.project_type, pd.legal_name developer, pd.slug developer_slug,
            di.name district, t.name taluka, p.pincode, DATE_FORMAT(p.latest_completion, '%Y-%m-%d') completion, p.total_units,
            p.location_status, p.lat, p.lng, p.price_min_inr, p.price_confidence, p.address, p.location_accuracy_m,
            (SELECT GROUP_CONCAT(rr.rera_id ORDER BY rr.registration_date SEPARATOR ', ') FROM rera_registrations rr WHERE rr.project_id = p.id) rera_ids,
            g.name brand, g.slug brand_slug
       FROM ${OWNER_FROM}
       LEFT JOIN developer_groups g ON g.id = ${OW_GID}
       LEFT JOIN geo_areas di ON di.id = p.district_id LEFT JOIN geo_areas t ON t.id = p.taluka_id
      WHERE p.id IN (${ids.map(() => "?").join(",")})`,
    ids,
  );
  const addrs = await reraAddresses(ids);
  const byId = new Map(rows.map((r) => [Number(r.id), r]));
  return ids.flatMap((id) => {
    const r = byId.get(id);
    if (!r) return [];
    return [{
      id, slug: r.slug, name: displayName(r.name), status: r.status, projectType: r.project_type,
      developer: r.developer ? displayName(r.developer) : null, developerSlug: r.developer_slug, district: r.district, taluka: r.taluka,
      pincode: r.pincode, completion: r.completion, totalUnits: r.total_units == null ? null : Number(r.total_units), locationStatus: r.location_status,
      lat: r.lat == null ? null : Number(r.lat), lng: r.lng == null ? null : Number(r.lng), reraIds: r.rera_ids ?? "",
      priceMin: r.price_min_inr == null ? null : Number(r.price_min_inr), priceConfidence: r.price_confidence,
      address: formatProjectAddress({ rera: addrs.get(id), address: r.address, taluka: r.taluka, district: r.district, pincode: r.pincode }),
      accuracyM: r.location_accuracy_m == null ? null : Number(r.location_accuracy_m),
      brand: r.brand ? displayName(r.brand) : null, brandSlug: r.brand_slug,
    }];
  });
}

export const PROJECT_INDEX_PAGE_SIZE = 24;

/** Projects of a brand (all its confirmed promoter entities + overrides), soonest completion first. */
export async function listBrandProjects(groupId: number, opts: { activeOnly: boolean; page: number }) {
  const size = PROJECT_INDEX_PAGE_SIZE;
  const where = `p.is_published = 1 AND ${BRAND_PROJECTS}${opts.activeOnly ? ` AND ${ACTIVE}` : ""}`;
  const [c] = await query<{ n: number }>(`SELECT COUNT(*) n FROM projects p WHERE ${where}`, [groupId, groupId]);
  const ids = await query<{ id: number }>(
    `SELECT p.id FROM projects p WHERE ${where} ORDER BY p.latest_completion IS NULL, p.latest_completion ASC, p.id LIMIT ? OFFSET ?`,
    [groupId, groupId, size, (opts.page - 1) * size],
  );
  return { items: await loadCards(ids.map((r) => Number(r.id))), total: Number(c?.n ?? 0), page: opts.page, pageSize: size };
}

/**
 * Project index (/projects): every search word must appear in the project name, its developer (brand or promoter
 * legal name), or its address / locality / pincode; a RERA ID finds its project. Filters: priority-area chips
 * (projects.area_rank), status group, district. Area-first order, like Explore.
 */
export type IndexSearchScope = {
  /** false: the street address / PIN code is locked for this viewer, so it is not searched (lib/access). */
  address: boolean;
  /** Projects whose own override locks their address: matched on name / developer / area only. */
  addressLockedIds?: readonly number[];
};

export async function listProjectIndex(params: ProjectIndexParams, scope: IndexSearchScope = { address: true }) {
  const size = PROJECT_INDEX_PAGE_SIZE;
  const order = await projectOrder();
  const rank = areaRankOfKey(params.area);
  const statuses: readonly string[] | null = params.status ? STATUS_GROUPS[params.status] : null;
  let districtId: number | null = null;
  if (params.district) {
    const [d] = await query<{ id: number }>("SELECT id FROM geo_areas WHERE level = 'district' AND slug = ? LIMIT 1", [params.district]);
    if (!d) return { items: [], total: 0, page: params.page, pageSize: size };
    districtId = Number(d.id);
  }
  const matches = params.q ? await searchProjectIds(params.q, scope) : null;
  const list = order.filter(
    (r) => (!rank || r.rank === rank) && (!statuses || statuses.includes(r.status)) && (districtId == null || r.districtId === districtId) && (!matches || matches.has(r.id)),
  );
  const ids = list.slice((params.page - 1) * size, params.page * size).map((r) => r.id);
  return { items: await loadCards(ids), total: list.length, page: params.page, pageSize: size };
}

type OrderRow = { id: number; rank: number; status: string; districtId: number | null };
let orderCache: { at: number; rows: OrderRow[] } | null = null;

/**
 * Every published project in index order (area first: Malad … Borivali, then ongoing, located, latest completion),
 * cached for 60 s: sorting 22k rows takes ~0.2 s on this database, and filters are cheap in memory.
 */
async function projectOrder(): Promise<OrderRow[]> {
  if (orderCache && Date.now() - orderCache.at < OWNER_TTL_MS) return orderCache.rows;
  const rows = await query<{ id: number; area_rank: number | null; derived_status: string; district_id: number | null }>(
    `SELECT p.id, p.area_rank, p.derived_status, p.district_id FROM projects p WHERE p.is_published = 1
      ORDER BY COALESCE(p.area_rank, 99), ${ACTIVE} DESC, (p.location_status <> 'pending') DESC, p.latest_completion IS NULL, p.latest_completion DESC, p.id`,
  );
  const out = rows.map((r) => ({ id: Number(r.id), rank: Number(r.area_rank ?? 99), status: r.derived_status, districtId: r.district_id == null ? null : Number(r.district_id) }));
  orderCache = { at: Date.now(), rows: out };
  return out;
}

/** Published project ids matching a /projects search (see listProjectIndex). */
async function searchProjectIds(q: string, scope: IndexSearchScope): Promise<Set<number>> {
  const lockedIds = (scope.addressLockedIds ?? []).filter((n) => Number.isInteger(n) && n > 0);
  const parts = ["p.is_published = 1"];
  const args: unknown[] = [];
  {
    const rera = q.toUpperCase().replace(/\s/g, "");
    if (isValidReraId(rera)) {
      parts.push("p.id IN (SELECT rr.project_id FROM rera_registrations rr WHERE rr.rera_id = ?)");
      args.push(rera);
    } else {
      // Every word must appear in the project name, its developer (promoter legal name, confirmed brand or override),
      // or its address, locality, taluka, pincode or MahaRERA street / locality. Semi-joins keep this index-friendly.
      const words = q.split(/\s+/).filter((w) => w.length >= 2).slice(0, 6);
      if (!words.length) return new Set();
      // Street address, PIN code and the filed street / locality / village are searched only when this viewer may see
      // the address (header.address); otherwise a search could confirm a locked address word by word.
      const addrGuard = !scope.address ? null : lockedIds.length ? `p.id NOT IN (${lockedIds.join(",")})` : "1=1";
      for (const w of words) {
        const l = likeTerm(w);
        parts.push(`(p.name LIKE ? OR (${addrGuard ?? "0=1"} AND (p.address LIKE ? OR p.pincode LIKE ?))
          OR p.developer_id IN (SELECT d1.id FROM developers d1 WHERE d1.legal_name LIKE ?)
          OR p.id IN (SELECT o1.project_id FROM project_developer_overrides o1 JOIN developer_groups g1 ON g1.id = o1.group_id WHERE g1.name LIKE ?)
          OR (p.developer_id IN (SELECT bl.developer_id FROM brand_links bl JOIN developer_groups g2 ON g2.id = bl.group_id
                                   JOIN developers bd ON bd.id = bl.developer_id AND bd.group_id = bl.group_id
                                  WHERE bl.status = 'confirmed' AND bl.unlinked_at IS NULL AND g2.name LIKE ?)
              AND NOT EXISTS (SELECT 1 FROM project_developer_overrides o2 WHERE o2.project_id = p.id))
          OR p.locality_id IN (SELECT a1.id FROM geo_areas a1 WHERE a1.name LIKE ?)
          OR p.taluka_id IN (SELECT a2.id FROM geo_areas a2 WHERE a2.name LIKE ?)
          OR (${addrGuard ?? "0=1"} AND p.id IN (SELECT rr.project_id FROM rera_registrations rr JOIN rera_project_details rd ON rd.rera_id = rr.rera_id
                       WHERE rd.street LIKE ? OR rd.locality LIKE ? OR rd.village LIKE ?))
          OR p.area_rank = ?)`);
        // A priority-area word ("Kandivli", "Malad") also matches that area's precomputed rank (lib/area-rank).
        args.push(l, l, l, l, l, l, l, l, l, l, l, areaInText(w)?.rank ?? -1);
      }
    }
  }
  const rows = await query<{ id: number }>(`SELECT p.id FROM projects p WHERE ${parts.join(" AND ")}`, args);
  return new Set(rows.map((r) => Number(r.id)));
}
