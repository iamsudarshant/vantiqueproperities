import "server-only";
import { cache } from "react";
import { approximateLabel, cleanPart, formatProjectAddress, formatShortAddress, pincodeLabel, titleCase, type ReraAddress } from "./address";
import { ensureAreaRanks } from "./area-rank-db";
import { query } from "./db";
import { STATUS_GROUPS, type Filters } from "./filters";
import { displayName, isValidReraId } from "./format";
import { developerInitials, resolveBadges } from "./map-badge";
import type { PublicBasis } from "./market/best";
import { priceLabel as marketPriceLabel } from "./market/sources";
import { bboxAround } from "./sources/geo-math";
import { hasSitePinSql, isAreaPin } from "./area-pin";

export const PAGE_SIZE = 24;

export type ProjectCard = {
  id: number;
  slug: string;
  name: string;
  status: string;
  projectType: string | null;
  developer: string | null;
  developerSlug: string | null;
  district: string | null;
  taluka: string | null;
  pincode: string | null;
  completion: string | null;
  totalUnits: number | null;
  locationStatus: "verified" | "geocoded" | "pending";
  lat: number | null;
  lng: number | null;
  reraIds: string;
  priceMin: number | null;
  priceConfidence: string;
  /** One-line address (lib/address formatProjectAddress): MahaRERA address, else projects.address, else area. */
  address: string | null;
  /** Stored location accuracy in metres (null when unknown). */
  accuracyM: number | null;
};

type Where = { sql: string; params: unknown[]; joins: string };

/** Integer ids as a SQL list (ids come from public_access_rules; anything that is not a positive integer is dropped). */
const idList = (ids: readonly number[]) => ids.filter((n) => Number.isInteger(n) && n > 0).join(",") || "0";

/** " AND p.id NOT IN (...)" for the projects whose own override locks the value a predicate uses (lib/access). */
function unlessLocked(f: Filters, field: keyof NonNullable<Filters["lockedIds"]>): string {
  const ids = f.lockedIds?.[field];
  return ids?.length ? ` AND p.id NOT IN (${idList(ids)})` : "";
}

/**
 * Builds a parameterised WHERE clause. Every user value goes through params, never string concatenation (the only
 * inlined values are integer project ids from publicFilters' `lockedIds`).
 */
export function buildWhere(f: Filters): Where {
  const parts = ["p.is_published = 1"];
  const params: unknown[] = [];
  let joins = "";

  const statuses = f.status.flatMap((g) => STATUS_GROUPS[g]);
  if (statuses.length) {
    parts.push(`p.derived_status IN (${statuses.map(() => "?").join(",")})`);
    params.push(...statuses);
  }
  if (f.type.length) {
    parts.push(`(p.project_type IN (${f.type.map(() => "?").join(",")})${unlessLocked(f, "type")})`);
    params.push(...f.type);
  }
  if (f.district) {
    parts.push("p.district_id = (SELECT id FROM geo_areas WHERE level = 'district' AND slug = ? LIMIT 1)");
    params.push(f.district);
  }
  if (f.taluka) {
    parts.push("p.taluka_id IN (SELECT id FROM geo_areas WHERE level IN ('taluka','ward') AND slug = ?)");
    params.push(f.taluka);
  }
  if (f.locality) {
    parts.push(`(p.pincode = ?${unlessLocked(f, "address")})`);
    params.push(f.locality);
  }
  if (f.village) {
    parts.push(`(EXISTS (SELECT 1 FROM rera_registrations rv JOIN rera_project_details dv ON dv.rera_id = rv.rera_id WHERE rv.project_id = p.id AND dv.village = ?)${unlessLocked(f, "address")})`);
    params.push(f.village);
  }
  if (f.zone) {
    parts.push("p.pincode IN (SELECT pc.pincode FROM pincodes pc JOIN geo_areas z ON z.id = pc.market_zone_id WHERE z.slug = ?)");
    params.push(f.zone);
  }
  if (f.developer) {
    parts.push("d.slug = ?");
    params.push(f.developer);
  }
  if (f.from) {
    parts.push(`(p.latest_completion >= ?${unlessLocked(f, "completion")})`);
    params.push(`${f.from}-01-01`);
  }
  if (f.to) {
    parts.push(`(p.latest_completion <= ?${unlessLocked(f, "completion")})`);
    params.push(`${f.to}-12-31`);
  }
  if (f.minUnits) {
    parts.push(`(p.total_units >= ?${unlessLocked(f, "units")})`);
    params.push(f.minUnits);
  }
  if (f.located) parts.push("p.location_status <> 'pending'");
  if (f.bbox) {
    // Uses ix_projects_latlng; a box is at most ~1.5 degrees (parseBbox).
    parts.push(`p.lat BETWEEN ? AND ? AND p.lng BETWEEN ? AND ?${unlessLocked(f, "pin")}`);
    params.push(f.bbox[1], f.bbox[3], f.bbox[0], f.bbox[2]);
  }
  if (f.view) {
    // Main-map viewport ("Search as I move the map"): only located projects inside it (ix_projects_pub_loc).
    parts.push(`p.location_status <> 'pending' AND p.lat BETWEEN ? AND ? AND p.lng BETWEEN ? AND ?${unlessLocked(f, "pin")}`);
    params.push(f.view[1], f.view[3], f.view[0], f.view[2]);
  }
  if (f.q) {
    const rera = f.q.toUpperCase().replace(/\s/g, "");
    if (isValidReraId(rera)) {
      parts.push("EXISTS (SELECT 1 FROM rera_registrations rr WHERE rr.project_id = p.id AND rr.rera_id = ?)");
      params.push(rera);
    } else {
      // Prefix match on each word via LIKE for short queries; FULLTEXT for longer ones.
      const words = f.q.split(/\s+/).filter((w) => w.length >= 2).slice(0, 6);
      if (words.length && f.publicSearch) {
        // Public visitors while the street address / PIN code is locked (lib/access publicFilters): search_text also
        // holds the PIN code, so only the name, developer, taluka and district are searched.
        const pub = "(p.name LIKE ? OR d.legal_name LIKE ? OR p.taluka_id IN (SELECT ga.id FROM geo_areas ga WHERE ga.name LIKE ?) OR p.district_id IN (SELECT gd.id FROM geo_areas gd WHERE gd.name LIKE ?))";
        parts.push(`(${words.map(() => pub).join(" AND ")})`);
        for (const w of words) {
          const like = `%${w.replace(/[%_\\]/g, "\\$&")}%`;
          params.push(like, like, like, like);
        }
      } else if (words.length) {
        // A project whose own override locks its address is matched on its name only (search_text holds the PIN code).
        const full = `(p.name LIKE ? OR (p.search_text LIKE ?${unlessLocked(f, "address")}))`;
        parts.push(`(${words.map(() => full).join(" AND ")})`);
        for (const w of words) {
          const like = `%${w.replace(/[%_\\]/g, "\\$&")}%`;
          params.push(like, like);
        }
      }
    }
  }
  joins += " LEFT JOIN developers d ON d.id = p.developer_id";
  return { sql: parts.join(" AND "), params, joins };
}

/** The previous default order (also the fallback while migration 028 is not applied). */
const RELEVANCE = `${hasSitePinSql()} DESC, (p.latest_completion >= CURDATE()) DESC, p.latest_completion IS NULL, p.latest_completion ASC, p.id`;

const ORDER: Record<Filters["sort"], string> = {
  // Area first (owner request 2026-11-18: Malad, Kandivali, Goregaon, Jogeshwari, Andheri, Borivali; lib/area-rank),
  // then located first, then upcoming completions (soonest first), then overdue/unknown.
  relevance: `COALESCE(p.area_rank, 99) ASC, ${RELEVANCE}`,
  completion_asc: "p.latest_completion IS NULL, p.latest_completion ASC, p.id",
  completion_desc: "p.latest_completion IS NULL, p.latest_completion DESC, p.id",
  units_desc: "p.total_units IS NULL, p.total_units DESC, p.id",
  // Latest registration date (newest phase) first; `rg` is joined only for this sort (see listProjects).
  registered_desc: "rg.last_reg IS NULL, rg.last_reg DESC, p.id",
  name_asc: "p.name ASC, p.id",
};

const CARD_SELECT = `
  p.id, p.slug, p.name, p.derived_status status, p.project_type, d.legal_name developer, d.slug developer_slug,
  di.name district, t.name taluka, p.pincode, DATE_FORMAT(p.latest_completion, '%Y-%m-%d') completion, p.total_units,
  p.location_status, p.lat, p.lng, p.price_min_inr, p.price_confidence, p.address, p.location_accuracy_m,
  (SELECT GROUP_CONCAT(rr.rera_id ORDER BY rr.registration_date SEPARATOR ', ') FROM rera_registrations rr WHERE rr.project_id = p.id) rera_ids`;

const CARD_JOINS = " LEFT JOIN geo_areas di ON di.id = p.district_id LEFT JOIN geo_areas t ON t.id = p.taluka_id";

type CardRow = {
  id: number; slug: string; name: string; status: string; project_type: string | null; developer: string | null;
  developer_slug: string | null; district: string | null; taluka: string | null; pincode: string | null; completion: string | null;
  total_units: number | null; location_status: ProjectCard["locationStatus"]; lat: string | null; lng: string | null;
  price_min_inr: number | null; price_confidence: string; rera_ids: string | null; address: string | null; location_accuracy_m: number | null;
};

/**
 * The MahaRERA address (rera_project_details, from the manual assessment) per project: the first registration with
 * a street or locality on file. Only ~100 rows exist, so this is one small indexed query per page.
 */
export async function reraAddresses(projectIds: number[]): Promise<Map<number, ReraAddress>> {
  const out = new Map<number, ReraAddress>();
  if (!projectIds.length) return out;
  const rows = await query<{ project_id: number } & ReraAddress>(
    `SELECT rr.project_id, d.street, d.locality, d.village, d.taluka, d.district, d.pincode
       FROM rera_registrations rr JOIN rera_project_details d ON d.rera_id = rr.rera_id
      WHERE rr.project_id IN (${projectIds.map(() => "?").join(",")})
      ORDER BY (d.street IS NOT NULL OR d.locality IS NOT NULL) DESC, rr.registration_date, rr.rera_id`,
    projectIds,
  );
  for (const r of rows) if (!out.has(Number(r.project_id))) out.set(Number(r.project_id), r);
  return out;
}

function toCard(r: CardRow, rera?: ReraAddress | null): ProjectCard {
  return {
    id: Number(r.id), slug: r.slug, name: displayName(r.name), status: r.status, projectType: r.project_type, developer: r.developer ? displayName(r.developer) : null,
    developerSlug: r.developer_slug, district: r.district, taluka: r.taluka, pincode: r.pincode, completion: r.completion,
    totalUnits: r.total_units == null ? null : Number(r.total_units), locationStatus: r.location_status,
    lat: r.lat == null ? null : Number(r.lat), lng: r.lng == null ? null : Number(r.lng), reraIds: r.rera_ids ?? "",
    priceMin: r.price_min_inr == null ? null : Number(r.price_min_inr), priceConfidence: r.price_confidence,
    address: formatProjectAddress({ rera, address: r.address, taluka: r.taluka, district: r.district, pincode: r.pincode }),
    accuracyM: r.location_accuracy_m == null ? null : Number(r.location_accuracy_m),
  };
}

/** Cards for the given published project ids, in the given order (used by the builder pages). */
export async function projectCardsByIds(ids: number[]): Promise<ProjectCard[]> {
  if (!ids.length) return [];
  const rows = await query<CardRow>(
    `SELECT ${CARD_SELECT} FROM projects p LEFT JOIN developers d ON d.id = p.developer_id ${CARD_JOINS}
      WHERE p.is_published = 1 AND p.id IN (${ids.map(() => "?").join(",")})`,
    ids,
  );
  const byId = new Map(rows.map((r) => [Number(r.id), r]));
  const addrs = await reraAddresses(ids);
  return ids.flatMap((id) => {
    const r = byId.get(id);
    return r ? [toCard(r, addrs.get(id))] : [];
  });
}

/** An ORDER BY in which projects whose own override locks the sorted value sort as unknown (NULL). */
export function lockedOrder(order: string, f: Pick<Filters, "lockedIds">): string {
  const l = f.lockedIds;
  if (!l) return order;
  const nullFor = (col: string, ids?: readonly number[]) => (o: string) =>
    ids?.length ? o.split(col).join(`(CASE WHEN p.id IN (${idList(ids)}) THEN NULL ELSE ${col} END)`) : o;
  return [nullFor("p.latest_completion", l.completion), nullFor("p.total_units", l.units), nullFor("rg.last_reg", l.registrationDates)].reduce((o, fn) => fn(o), order);
}

export async function listProjects(f: Filters): Promise<{ items: ProjectCard[]; total: number; located: number; page: number; pageSize: number }> {
  const w = buildWhere(f);
  // The count runs in parallel with the page query (perf 2026-11-18: they used to run one after the other).
  const countP = query<{ total: number; located: number }>(
    `SELECT COUNT(*) total, SUM(p.location_status <> 'pending') located FROM projects p ${w.joins} WHERE ${w.sql}`,
    w.params,
  );
  countP.catch(() => {}); // awaited below; avoids an unhandled rejection while ensureAreaRanks runs
  // Two steps: (1) sort + page on ids only, (2) load card fields (incl. the per-project RERA-ID list)
  // for just that page. Computing the correlated GROUP_CONCAT for every matching row before the sort
  // made the "newest registration" sort take ~1 s on 22k projects.
  const regJoin = f.sort === "registered_desc"
    ? " LEFT JOIN (SELECT project_id, MAX(registration_date) last_reg FROM rera_registrations GROUP BY project_id) rg ON rg.project_id = p.id"
    : "";
  // Area ranks are precomputed (projects.area_rank, migration 028); NULL rows are filled first. Without the column
  // (migration not applied yet) the previous order is used.
  const order = lockedOrder(f.sort === "relevance" && !(await ensureAreaRanks()) ? RELEVANCE : ORDER[f.sort], f);
  const [[count], page] = await Promise.all([countP, query<{ id: number }>(
    `SELECT p.id FROM projects p ${w.joins}${regJoin} WHERE ${w.sql} ORDER BY ${order} LIMIT ? OFFSET ?`,
    [...w.params, PAGE_SIZE, (f.page - 1) * PAGE_SIZE],
  )]);
  const ids = page.map((r) => Number(r.id));
  const rows = ids.length
    ? await query<CardRow>(
        `SELECT ${CARD_SELECT} FROM projects p LEFT JOIN developers d ON d.id = p.developer_id ${CARD_JOINS} WHERE p.id IN (${ids.map(() => "?").join(",")})`,
        ids,
      )
    : [];
  const byId = new Map(rows.map((r) => [Number(r.id), r]));
  const addrs = await reraAddresses(ids);
  const items = ids.flatMap((id) => {
    const r = byId.get(id);
    return r ? [toCard(r, addrs.get(id))] : [];
  });
  return { items, total: Number(count?.total ?? 0), located: Number(count?.located ?? 0), page: f.page, pageSize: PAGE_SIZE };
}

export type MapFeatureCollection = {
  type: "FeatureCollection";
  features: Array<{
    type: "Feature";
    id: number;
    geometry: { type: "Point"; coordinates: [number, number] };
    properties: {
      id: number; slug: string; name: string; status: string; developer: string | null; completion: string | null; units: number | null; loc: string;
      /** Taluka name, else district name. */
      area: string | null;
      /** One-line address (lib/address). */
      addr: string | null;
      /** Location accuracy in metres; > 250 is shown as "Location approximate". */
      acc: number | null;
      ptype: string | null;
      /** Best PUBLIC price (lib/market): verified > developer-published > cited manual entry; else projects.price_min_inr. */
      priceMin: number | null;
      priceConf: string;
      priceMax: number | null;
      /** verified | developer_claim | staff_cited | manual_cited; null when only the legacy projects.* price is known. */
      priceBasis: string | null;
      /** Display label with source + date, e.g. "Developer-published price, 12 Nov 2026"; null without a price. */
      priceLabel: string | null;
      /** YYYY-MM-DD the price was published / read; null if unknown. */
      priceAsOf: string | null;
      /** Badge initials of the canonical developer (entity group, else promoter); same for every project of it. */
      ini: string;
      /** Canonical badge key: `g:<developer_groups.id>`, else `d:<developers.id>`, else `p:<project id>`. */
      bk: string;
      /** Approved public logo of that canonical developer (a URL we serve), else null → initials. */
      logo: string | null;
      /** Approved public project image for the card hero (a URL we serve), else null → gradient + monogram. */
      img: string | null;
      imgW: number | null;
      imgH: number | null;
      imgCredit: string | null;
    };
  }>;
};

export { developerInitials } from "./map-badge";

/**
 * Developer badges (initials + approved logo) for specific projects, with the same rules as the main map's pins
 * (lib/map-badge resolveBadges). Used for the highlighted pin on project pages and in the admin pin tool.
 */
export async function projectBadges(projectIds: number[]): Promise<Array<{ projectId: number; key: string; ini: string; logo: string | null }>> {
  if (!projectIds.length) return [];
  const rows = await query<{ id: number; name: string; developer: string | null; dev_id: number | null; grp_id: number | null; grp_name: string | null; grp_logo: string | null; dev_logo: string | null }>(
    `SELECT p.id, p.name, d.legal_name developer, p.developer_id dev_id, COALESCE(p.developer_group_id, d.group_id) grp_id, g.name grp_name,
            (SELECT m.storage_key FROM media_assets m WHERE m.id = g.logo_media_id AND m.asset_type = 'logo' AND ${APPROVED_MEDIA}) grp_logo,
            (SELECT m.storage_key FROM media_assets m WHERE m.id = d.logo_asset_id AND m.asset_type = 'logo' AND ${APPROVED_MEDIA}) dev_logo
       FROM projects p LEFT JOIN developers d ON d.id = p.developer_id
       LEFT JOIN developer_groups g ON g.id = COALESCE(p.developer_group_id, d.group_id)
      WHERE p.id IN (${projectIds.map(() => "?").join(",")})`,
    projectIds,
  );
  const { publicUrl } = await import("./storage");
  const badges = resolveBadges(rows.map((r) => ({
    projectId: Number(r.id), developerId: r.dev_id == null ? null : Number(r.dev_id), groupId: r.grp_id == null ? null : Number(r.grp_id),
    developerName: r.developer ? displayName(r.developer) : null, groupName: r.grp_name ? displayName(r.grp_name) : null, projectName: r.name,
    groupLogo: r.grp_logo ? publicUrl(r.grp_logo) : null, developerLogo: r.dev_logo ? publicUrl(r.dev_logo) : null,
  })));
  return projectIds.flatMap((id) => {
    const b = badges.get(id);
    return b ? [{ projectId: id, key: b.key, ini: b.ini, logo: b.logo }] : [];
  });
}

// Approved for display: public (rights allow it) AND an editor approved it (docs/ASSETS.md). Only stored files, never external URLs.
const APPROVED_MEDIA = "m.is_public = 1 AND m.display_approved = 1 AND m.storage_key IS NOT NULL";

/**
 * All located projects matching the filters (only verified/geocoded points; never placeholders). `limit` caps the
 * rows read (the API passes its unbounded-request cap + 1, so a capped request no longer loads every card).
 * Unredacted: callers that serve public visitors apply lib/access redactFeatures / redactMapProps.
 */
export async function mapPoints(f: Filters, limit = 20000): Promise<MapFeatureCollection> {
  return mapFeatures(buildWhere({ ...f, located: true }), limit);
}

/**
 * Full popup-card properties for specific located projects (the main map loads slim pins and asks for the card
 * of a pin only when it is hovered or tapped). At most 100 ids.
 */
export async function mapCards(projectIds: number[]): Promise<MapFeatureCollection> {
  const ids = [...new Set(projectIds.filter((n) => Number.isInteger(n) && n > 0))].slice(0, 100);
  if (!ids.length) return { type: "FeatureCollection", features: [] };
  return mapFeatures({
    sql: `p.is_published = 1 AND p.location_status <> 'pending' AND p.id IN (${ids.map(() => "?").join(",")})`,
    params: ids,
    joins: " LEFT JOIN developers d ON d.id = p.developer_id",
  });
}

/** Pin-only properties: enough to draw the developer badge, the status ring and the street-level label. */
export type MapPinProps = Pick<MapFeatureCollection["features"][number]["properties"], "id" | "slug" | "name" | "status" | "developer" | "loc" | "ini" | "bk" | "logo"> & {
  /** Marks a slim pin: the popup card is loaded on demand from /api/projects/map/cards. */
  slim: 1;
};
export type MapPinCollection = {
  type: "FeatureCollection";
  features: Array<{ type: "Feature"; id: number; geometry: { type: "Point"; coordinates: [number, number] }; properties: MapPinProps }>;
};

/** Above every project we hold (25,098 on 2026-12-30), so no pin is dropped; one more than PUBLIC_MAP_SLIM_CAP (lib/access), so a cut can be reported. */
const MAP_PINS_MAX = 50_001;

/**
 * Slim pins for the main map (perf 2026-11-18): ~6x smaller than mapPoints, normally limited to the (padded)
 * viewport via `f.view`. Same filters, same badge rules.
 */
export async function mapPins(f: Filters, limit = MAP_PINS_MAX): Promise<MapPinCollection> {
  const cap = Math.max(1, Math.min(MAP_PINS_MAX, Math.floor(limit)));
  const w = buildWhere({ ...f, located: true });
  const rows = await query<{
    id: number; slug: string; name: string; status: string; developer: string | null; lat: string; lng: string; loc: string;
    dev_id: number | null; grp_id: number | null; grp_name: string | null; grp_logo: string | null; dev_logo: string | null;
  }>(
    `SELECT p.id, p.slug, p.name, p.derived_status status, d.legal_name developer, p.lat, p.lng, p.location_status loc,
            p.developer_id dev_id, COALESCE(p.developer_group_id, d.group_id) grp_id, g.name grp_name,
            (SELECT m.storage_key FROM media_assets m WHERE m.id = g.logo_media_id AND m.asset_type = 'logo' AND ${APPROVED_MEDIA}) grp_logo,
            (SELECT m.storage_key FROM media_assets m WHERE m.id = d.logo_asset_id AND m.asset_type = 'logo' AND ${APPROVED_MEDIA}) dev_logo
       FROM projects p ${w.joins}
       LEFT JOIN developer_groups g ON g.id = COALESCE(p.developer_group_id, d.group_id)
      WHERE ${w.sql} ORDER BY ${cap < MAP_PINS_MAX - 1 ? "COALESCE(p.area_rank, 99), " : ""}p.id LIMIT ?`,
    [...w.params, cap],
  );
  const { publicUrl } = await import("./storage");
  const badges = resolveBadges(rows.map((r) => ({
    projectId: Number(r.id), developerId: r.dev_id == null ? null : Number(r.dev_id), groupId: r.grp_id == null ? null : Number(r.grp_id),
    developerName: r.developer ? displayName(r.developer) : null, groupName: r.grp_name ? displayName(r.grp_name) : null, projectName: r.name,
    groupLogo: r.grp_logo ? publicUrl(r.grp_logo) : null, developerLogo: r.dev_logo ? publicUrl(r.dev_logo) : null,
  })));
  return {
    type: "FeatureCollection",
    features: rows.map((r) => {
      const id = Number(r.id);
      const b = badges.get(id)!;
      return {
        type: "Feature" as const,
        id,
        geometry: { type: "Point" as const, coordinates: [Number(r.lng), Number(r.lat)] as [number, number] },
        properties: { id, slug: r.slug, name: displayName(r.name), status: r.status, developer: r.developer ? displayName(r.developer) : null, loc: r.loc, ini: b.ini, bk: b.key, logo: b.logo, slim: 1 as const },
      };
    }),
  };
}

async function mapFeatures(w: Where, limit = 20000): Promise<MapFeatureCollection> {
  const rows = await query<{
    id: number; slug: string; name: string; status: string; developer: string | null; completion: string | null; units: number | null;
    lat: string; lng: string; loc: string; area: string | null; ptype: string | null; acc: number | null; address: string | null; pincode: string | null; taluka: string | null; district: string | null; price_min_inr: number | string | null; price_confidence: string;
    price_max_inr: number | string | null; pp_min: number | string | null; pp_max: number | string | null; pp_basis: string | null; pp_source: string | null; pp_asof: string | null; pp_snap_ok: number | null;
    dev_id: number | null; grp_id: number | null; grp_name: string | null; grp_logo: string | null; dev_logo: string | null;
  }>(
    `SELECT p.id, p.slug, p.name, p.derived_status status, d.legal_name developer,
            DATE_FORMAT(p.latest_completion, '%Y-%m') completion, p.total_units units, p.lat, p.lng, p.location_status loc,
            COALESCE(t.name, di.name) area, p.project_type ptype, p.location_accuracy_m acc, p.address, p.pincode, t.name taluka, di.name district, p.price_min_inr, p.price_confidence,
            p.price_max_inr, pp.price_min_inr pp_min, pp.price_max_inr pp_max, pp.basis pp_basis, pp.source_name pp_source,
            DATE_FORMAT(pp.as_of, '%Y-%m-%d') pp_asof, (pp.project_price_snapshot <=> p.price_min_inr) pp_snap_ok,
            p.developer_id dev_id, COALESCE(p.developer_group_id, d.group_id) grp_id, g.name grp_name,
            (SELECT m.storage_key FROM media_assets m WHERE m.id = g.logo_media_id AND m.asset_type = 'logo' AND ${APPROVED_MEDIA}) grp_logo,
            (SELECT m.storage_key FROM media_assets m WHERE m.id = d.logo_asset_id AND m.asset_type = 'logo' AND ${APPROVED_MEDIA}) dev_logo
       FROM projects p ${w.joins} ${CARD_JOINS}
       LEFT JOIN developer_groups g ON g.id = COALESCE(p.developer_group_id, d.group_id)
       LEFT JOIN project_public_price pp ON pp.project_id = p.id
      WHERE ${w.sql} LIMIT ?`,
    [...w.params, Math.max(1, Math.min(20000, Math.floor(limit)))],
  );
  const { publicUrl } = await import("./storage");
  const badges = resolveBadges(rows.map((r) => ({
    projectId: Number(r.id), developerId: r.dev_id == null ? null : Number(r.dev_id), groupId: r.grp_id == null ? null : Number(r.grp_id),
    developerName: r.developer ? displayName(r.developer) : null, groupName: r.grp_name ? displayName(r.grp_name) : null, projectName: r.name,
    groupLogo: r.grp_logo ? publicUrl(r.grp_logo) : null, developerLogo: r.dev_logo ? publicUrl(r.dev_logo) : null,
  })));
  // Card hero: one approved photo per project (primary first, then elevation, then site photo / other).
  const ids = rows.map((r) => Number(r.id));
  const addrs = await reraAddresses(ids);
  const heroes = new Map<number, { key: string; w: number | null; h: number | null; credit: string | null }>();
  if (ids.length) {
    const imgs = await query<{ project_id: number; storage_key: string; width: number | null; height: number | null; attribution: string | null; rights_holder: string | null }>(
      `SELECT pm.project_id, m.storage_key, m.width, m.height, m.attribution, m.rights_holder
         FROM project_media pm JOIN media_assets m ON m.id = pm.media_id
        WHERE ${APPROVED_MEDIA} AND m.kind = 'image' AND m.asset_type IN ('elevation','site_photo','amenity','other')
          AND pm.project_id IN (${ids.map(() => "?").join(",")})
        ORDER BY m.is_primary DESC, m.asset_type = 'elevation' DESC, pm.sort, m.id`,
      ids,
    );
    const wanted = new Set(ids);
    for (const i of imgs) {
      const pid = Number(i.project_id);
      if (wanted.has(pid) && !heroes.has(pid)) {
        heroes.set(pid, { key: i.storage_key, w: i.width == null ? null : Number(i.width), h: i.height == null ? null : Number(i.height), credit: i.attribution ?? i.rights_holder });
      }
    }
  }
  return {
    type: "FeatureCollection",
    features: rows.map((r) => {
      const id = Number(r.id);
      const b = badges.get(id)!;
      const hero = heroes.get(id);
      // project_public_price is used only while it still agrees with projects.price_min_inr (a configuration price
      // changed elsewhere invalidates it until npm run market:refresh); otherwise the legacy projects.* price is used.
      const pp = r.pp_basis != null && Number(r.pp_snap_ok) === 1 && r.pp_min != null;
      const priceMin = pp ? Number(r.pp_min) : r.price_min_inr == null ? null : Number(r.price_min_inr);
      const priceMax = pp ? (r.pp_max == null ? null : Number(r.pp_max)) : r.price_max_inr == null ? null : Number(r.price_max_inr);
      const priceBasis = pp ? r.pp_basis : null;
      const priceAsOf = pp ? r.pp_asof : null;
      const priceConf = pp ? (r.pp_basis === "verified" ? "verified" : "indicative") : r.price_confidence;
      const priceLabel = priceMin == null ? null : pp ? marketPriceLabel(r.pp_basis as PublicBasis, r.pp_source ?? "Source", r.pp_asof) : r.price_confidence === "verified" ? "Verified price" : "Indicative price";
      return {
        type: "Feature" as const,
        id,
        geometry: { type: "Point" as const, coordinates: [Number(r.lng), Number(r.lat)] as [number, number] },
        properties: {
          id, slug: r.slug, name: displayName(r.name), status: r.status, developer: r.developer ? displayName(r.developer) : null,
          completion: r.completion, units: r.units == null ? null : Number(r.units), loc: r.loc,
          area: r.area, ptype: r.ptype,
          addr: formatProjectAddress({ rera: addrs.get(id), address: r.address, taluka: r.taluka, district: r.district, pincode: r.pincode }),
          acc: r.acc == null ? null : Number(r.acc), priceMin, priceConf, priceMax, priceBasis, priceLabel, priceAsOf,
          ini: b.ini, bk: b.key, logo: b.logo,
          img: hero ? publicUrl(hero.key) : null, imgW: hero?.w ?? null, imgH: hero?.h ?? null, imgCredit: hero?.credit ?? null,
        },
      };
    }),
  };
}

export type FacetOption = { value: string; label: string; n: number };
export type LocationFacets = {
  talukas: FacetOption[]; localities: FacetOption[]; villages: FacetOption[];
  /** Options for the other filters, narrowed by every other chosen filter (see filterFacets). */
  filters?: FilterFacets;
};

/**
 * Counts for the non-location dropdowns and checkboxes (owner request 2026-11-24: "list suggested data according to
 * the inputs"). Each dimension is counted with every OTHER filter applied but not its own, so a visitor sees which
 * options still have projects. Dimensions the viewer may not filter on (lib/access publicFilters) are null, and
 * projects whose own override locks that value are left out of its counts, so the counts never reveal a locked value.
 *  - districts: projects per district (location below District is ignored);
 *  - statuses: per registry status group; types: per project type;
 *  - years: projects per completion year (the client turns these into "from" / "to" running totals);
 *  - units: projects with at least N units for each step.
 */
export type FilterFacets = {
  districts: FacetOption[];
  statuses: FacetOption[];
  types: FacetOption[] | null;
  years: FacetOption[] | null;
  units: FacetOption[] | null;
};

export const UNIT_STEPS = [20, 50, 100, 250, 500, 1000] as const;

export async function filterFacets(f: Filters, allow: { type: boolean; completion: boolean; units: boolean }): Promise<FilterFacets> {
  const base: Filters = { ...f, view: null, bbox: null, page: 1 };
  const notIn = (ids?: readonly number[]) => (ids?.length ? ` AND p.id NOT IN (${idList(ids)})` : "");
  const wd = buildWhere({ ...base, district: null, taluka: null, locality: null, village: null });
  const ws = buildWhere({ ...base, status: [] });
  const wt = buildWhere({ ...base, type: [] });
  const wy = buildWhere({ ...base, from: null, to: null });
  const wu = buildWhere({ ...base, minUnits: null });
  const unitCols = UNIT_STEPS.map((n) => `SUM(p.total_units >= ${n}) u${n}`).join(", ");
  const [dis, sts, typ, yrs, uns] = await Promise.all([
    query<{ slug: string; n: number }>(
      `SELECT g.slug, COUNT(*) n FROM projects p ${wd.joins} JOIN geo_areas g ON g.id = p.district_id WHERE ${wd.sql} GROUP BY g.slug`,
      wd.params,
    ),
    query<{ s: string; n: number }>(`SELECT p.derived_status s, COUNT(*) n FROM projects p ${ws.joins} WHERE ${ws.sql} GROUP BY p.derived_status`, ws.params),
    allow.type
      ? query<{ t: string; n: number }>(
          `SELECT p.project_type t, COUNT(*) n FROM projects p ${wt.joins} WHERE ${wt.sql} AND p.project_type IS NOT NULL${notIn(f.lockedIds?.type)} GROUP BY p.project_type`,
          wt.params,
        )
      : Promise.resolve(null),
    allow.completion
      ? query<{ y: number; n: number }>(
          `SELECT YEAR(p.latest_completion) y, COUNT(*) n FROM projects p ${wy.joins} WHERE ${wy.sql} AND p.latest_completion IS NOT NULL${notIn(f.lockedIds?.completion)} GROUP BY y ORDER BY y`,
          wy.params,
        )
      : Promise.resolve(null),
    allow.units
      ? query<Record<string, number | null>>(`SELECT ${unitCols} FROM projects p ${wu.joins} WHERE ${wu.sql}${notIn(f.lockedIds?.units)}`, wu.params)
      : Promise.resolve(null),
  ]);
  const groupOf = new Map<string, string>(Object.entries(STATUS_GROUPS).flatMap(([g, list]) => list.map((s) => [s, g] as [string, string])));
  const byGroup = new Map<string, number>();
  for (const r of sts) {
    const g = groupOf.get(r.s);
    if (g) byGroup.set(g, (byGroup.get(g) ?? 0) + Number(r.n));
  }
  return {
    districts: dis.map((d) => ({ value: d.slug, label: d.slug, n: Number(d.n) })),
    statuses: Object.keys(STATUS_GROUPS).map((g) => ({ value: g, label: g, n: byGroup.get(g) ?? 0 })),
    types: typ ? typ.map((t) => ({ value: t.t, label: t.t, n: Number(t.n) })) : null,
    years: yrs ? yrs.filter((y) => y.y >= 2000 && y.y <= 2100).map((y) => ({ value: String(y.y), label: String(y.y), n: Number(y.n) })) : null,
    units: uns ? UNIT_STEPS.map((n) => ({ value: String(n), label: String(n), n: Number(uns[0]?.[`u${n}`] ?? 0) })) : null,
  };
}

/**
 * Options for the optional location dropdowns after District (owner request 2026-11-18), from real data only:
 *  - Taluka / ward: projects.taluka_id (MahaRERA taluka, ~97 % of projects);
 *  - Locality: the project's PIN code area (projects.pincode, ~100 %), labelled with the suburb where it is known;
 *  - Village: the village filed with MahaRERA (rera_project_details.village; only projects with a detailed filing).
 * Each level's options depend on the levels above it (District → Taluka → Locality → Village) and on the other
 * filters (status, type, …), never on the map viewport. Counts are projects. Empty until a district is chosen.
 */
export async function locationFacets(
  f: Filters,
  opts: { hideAddress?: boolean; allow?: { type: boolean; completion: boolean; units: boolean } } = {},
): Promise<LocationFacets> {
  const [loc, filters] = await Promise.all([
    locationOnlyFacets(f, opts),
    filterFacets(f, opts.allow ?? { type: true, completion: true, units: true }),
  ]);
  return { ...loc, filters };
}

async function locationOnlyFacets(f: Filters, opts: { hideAddress?: boolean }): Promise<LocationFacets> {
  const empty: LocationFacets = { talukas: [], localities: [], villages: [] };
  if (!f.district) return empty;
  if (opts.hideAddress) {
    // Public visitors while header.address is locked (lib/access): Locality is the PIN code and Village is part of the
    // filed street address, so only talukas are offered (publicFilters drops those two filters as well).
    const wt = buildWhere({ ...f, view: null, bbox: null, page: 1, taluka: null, locality: null, village: null });
    const tal = await query<{ slug: string; name: string; n: number }>(
      `SELECT t.slug, t.name, COUNT(*) n FROM projects p ${wt.joins} JOIN geo_areas t ON t.id = p.taluka_id
        WHERE ${wt.sql} GROUP BY t.id, t.slug, t.name ORDER BY t.sort_order, t.name`,
      wt.params,
    );
    return { ...empty, talukas: tal.map((t) => ({ value: t.slug, label: t.name, n: Number(t.n) })) };
  }
  const base = { ...f, view: null, bbox: null, page: 1 };
  const wt = buildWhere({ ...base, taluka: null, locality: null, village: null });
  const wl = buildWhere({ ...base, locality: null, village: null });
  const wv = buildWhere({ ...base, village: null });
  const [tal, loc, vil] = await Promise.all([
    query<{ slug: string; name: string; n: number }>(
      `SELECT t.slug, t.name, COUNT(*) n FROM projects p ${wt.joins} JOIN geo_areas t ON t.id = p.taluka_id
        WHERE ${wt.sql} GROUP BY t.id, t.slug, t.name ORDER BY t.sort_order, t.name`,
      wt.params,
    ),
    query<{ pincode: string; n: number }>(
      `SELECT p.pincode, COUNT(*) n FROM projects p ${wl.joins} WHERE ${wl.sql} AND p.pincode IS NOT NULL GROUP BY p.pincode ORDER BY p.pincode`,
      wl.params,
    ),
    query<{ village: string; n: number }>(
      `SELECT dv.village, COUNT(DISTINCT p.id) n FROM projects p ${wv.joins}
         JOIN rera_registrations rv ON rv.project_id = p.id JOIN rera_project_details dv ON dv.rera_id = rv.rera_id
        WHERE ${wv.sql} AND dv.village IS NOT NULL GROUP BY dv.village ORDER BY dv.village`,
      wv.params,
    ),
  ]);
  return {
    talukas: tal.map((t) => ({ value: t.slug, label: t.name, n: Number(t.n) })),
    localities: loc.filter((l) => /^[1-9]\d{5}$/.test(l.pincode)).map((l) => ({ value: l.pincode, label: pincodeLabel(l.pincode), n: Number(l.n) }))
      .sort((a, b) => Number(a.label.startsWith("PIN")) - Number(b.label.startsWith("PIN")) || a.label.localeCompare(b.label)),
    // Village values are kept exactly as filed (the filter compares them); junk such as "Greater Mumbai (M Corp.) (Part) (802794)" is left out.
    villages: vil.flatMap((v) => {
      const c = cleanPart(v.village);
      return c && !/corp|\(\d+\)|\d{3,}/i.test(c) ? [{ value: v.village, label: titleCase(c), n: Number(v.n) }] : [];
    }),
  };
}

export type Suggestion = { kind: "project" | "developer" | "locality" | "rera"; label: string; sub: string; href: string };

/**
 * Search-box suggestions (at most 15). `showAddress(projectId)` decides whether a project's short street address may
 * be shown (the API passes the public-access policy, header.address); by default it is not (the public default), and
 * the taluka is shown instead.
 */
export async function suggest(qRaw: string, opts: { showAddress?: (projectId: number) => boolean } = {}): Promise<Suggestion[]> {
  const q = qRaw.trim().slice(0, 60);
  if (q.length < 2) return [];
  const rera = q.toUpperCase().replace(/\s/g, "");
  const out: Suggestion[] = [];
  if (/^P[RMCP]?\d{3,}/.test(rera)) {
    const rows = await query<{ rera_id: string; name: string; slug: string }>(
      `SELECT r.rera_id, p.name, p.slug FROM rera_registrations r JOIN projects p ON p.id = r.project_id
        WHERE r.rera_id LIKE ? AND p.is_published = 1 ORDER BY r.rera_id LIMIT 5`,
      [`${rera}%`],
    );
    out.push(...rows.map((r) => ({ kind: "rera" as const, label: r.rera_id, sub: displayName(r.name), href: `/projects/${r.slug}` })));
  }
  const like = `%${q.replace(/[%_\\]/g, "\\$&")}%`;
  const prefix = `${q.replace(/[%_\\]/g, "\\$&")}%`;
  const [areas, devs, projects] = await Promise.all([
    query<{ name: string; slug: string; level: string; parent: string | null; parent_slug: string | null }>(
      `SELECT a.name, a.slug, a.level, pa.name parent, pa.slug parent_slug FROM geo_areas a LEFT JOIN geo_areas pa ON pa.id = a.parent_id
        WHERE a.is_published = 1 AND a.level IN ('district','taluka','ward','market_zone','locality') AND a.name LIKE ?
        ORDER BY a.name LIKE ? DESC, a.level, a.name LIMIT 5`,
      [like, prefix],
    ),
    query<{ legal_name: string; slug: string; n: number }>(
      `SELECT d.legal_name, d.slug, COUNT(p.id) n FROM developers d JOIN projects p ON p.developer_id = d.id AND p.is_published = 1
        WHERE d.legal_name LIKE ? GROUP BY d.id ORDER BY d.legal_name LIKE ? DESC, n DESC LIMIT 5`,
      [like, prefix],
    ),
    query<{ id: number; name: string; slug: string; taluka: string | null; district: string | null; address: string | null; pincode: string | null; status: string }>(
      `SELECT p.id, p.name, p.slug, t.name taluka, di.name district, p.address, p.pincode, p.derived_status status FROM projects p
         LEFT JOIN geo_areas t ON t.id = p.taluka_id LEFT JOIN geo_areas di ON di.id = p.district_id
        WHERE p.is_published = 1 AND p.name LIKE ?
        ORDER BY p.name LIKE ? DESC, p.derived_status IN ('ongoing','ongoing_extended') DESC, p.name LIMIT 8`,
      [like, prefix],
    ),
  ]);
  for (const a of areas) {
    const param = a.level === "district" ? `district=${a.slug}` : a.level === "market_zone" ? `zone=${a.slug}` : `taluka=${a.slug}`;
    out.push({ kind: "locality", label: a.name, sub: a.parent && a.level !== "market_zone" ? `${a.level} · ${a.parent}` : a.level.replace("_", " "), href: `/?${param}` });
  }
  for (const d of devs) out.push({ kind: "developer", label: displayName(d.legal_name), sub: `${Number(d.n)} project${Number(d.n) === 1 ? "" : "s"}`, href: `/developers/${d.slug}` });
  // Projects: a short real address ("Bhoomi Park Road, Malad West"), not the registry taluka (owner request 2026-11-18).
  const addrs = opts.showAddress ? await reraAddresses(projects.map((p) => Number(p.id))) : new Map<number, ReraAddress>();
  for (const p of projects) {
    const short = opts.showAddress?.(Number(p.id))
      ? formatShortAddress({ rera: addrs.get(Number(p.id)), address: p.address, taluka: p.taluka, district: p.district, pincode: p.pincode })
      : null;
    out.push({ kind: "project", label: displayName(p.name), sub: short ?? p.taluka ?? "", href: `/projects/${p.slug}` });
  }
  return out.slice(0, 15);
}

export type ProjectDetail = ProjectCard & {
  /** projects.address as stored (the one-line display address is `address`). */
  rawAddress: string | null;
  /** "Location approximate (±1 km)" when the stored accuracy is coarser than 250 m. */
  approximate: string | null;
  /** The MahaRERA address as filed (reference for the admin pin tool). */
  reraAddress: ReraAddress | null;
  /** Developer badge for the map pin (same rules as the main map). */
  badge: { ini: string; logo: string | null };
  description: string | null;
  earliestCompletion: string | null;
  locationAccuracyM: number | null;
  locationSourceRef: string | null;
  locationSourceName: string | null;
  confidence: string;
  lastVerifiedAt: string | null;
  priceMax: number | null;
  registrations: Array<{
    reraId: string; registeredName: string; status: string; projectTypeRaw: string | null; promoter: string | null;
    registrationDate: string | null; originalCompletion: string | null; proposedCompletion: string | null; totalUnits: number | null;
    snapshotAsOf: string; qaFlags: string | null; sourceName: string; sourceUrl: string | null; attribution: string | null;
  }>;
  history: Array<{ reraId: string; field: string; oldValue: string | null; newValue: string | null; snapshotAsOf: string }>;
  configurations: Array<{ label: string; carpetMin: number | null; carpetMax: number | null; priceMin: number | null; priceMax: number | null; confidence: string; sourceRef: string | null; retrievedAt: string }>;
  districtSlug: string | null;
  talukaSlug: string | null;
  media: Array<{ id: number; kind: string; url: string; width: number | null; height: number | null; attribution: string | null; rightsHolder: string | null; licenceUrl: string | null; sourcePageUrl: string | null; role: string; title: string | null; posterUrl: string | null }>;
  nearby: Array<{ layer: string; label: string; name: string; status: string; distanceM: number; sourceRef: string | null }>;
};

/**
 * Nearest feature per infrastructure layer (straight-line, ST_Distance_Sphere) - an ESTIMATED value.
 * Point layers only: line layers (e.g. highways) are excluded, since a distance to "the highway" from a
 * straight-line point query would be misleading and ST_Distance_Sphere only supports points on MariaDB.
 */
export async function nearbyInfra(lat: number, lng: number) {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return [];
  const box = bboxAround(lat, lng, 25_000);
  const rows = await query<{ code: string; label: string; name: string | null; status: string; d: number; source_ref: string | null }>(
    `SELECT code, label, name, status, d, source_ref FROM (
        SELECT code, label, name, status, source_ref, d,
               ROW_NUMBER() OVER (PARTITION BY layer_id, status = 'operational' ORDER BY d) rn
          FROM (
            SELECT l.id layer_id, l.code, l.label, f.name, f.status, f.source_ref, vp_distance_m(?, ?, f.lat, f.lng) d
              FROM infra_features f JOIN infra_layers l ON l.id = f.layer_id
             WHERE l.is_published = 1 AND f.status <> 'unknown' AND f.gtype = 'POINT'
               AND f.lat BETWEEN ? AND ? AND f.lng BETWEEN ? AND ?
          ) y WHERE d < 25000
      ) x WHERE rn = 1 ORDER BY d`,
    [lat, lng, box.s, box.n, box.w, box.e],
  );
  return rows.map((r) => ({ layer: r.code, label: r.label, name: r.name ?? "Unnamed", status: r.status, distanceM: Math.round(Number(r.d)), sourceRef: r.source_ref }));
}

const openLicence = (rights: string) => rights === "cc_licence" || rights === "public_domain";
/** Only http(s) links are rendered as hrefs (stored URLs come from importers). */
function httpUrlOrNull(u: string | null): string | null {
  return u && /^https?:\/\//i.test(u) ? u : null;
}

/**
 * One published project by slug. Memoised per request (React cache): generateMetadata and the page share one load.
 * `withNearby` (default true) adds the nearest-infrastructure lookup; the project page asks for it only when the
 * viewer may see the Location intelligence module.
 */
export async function getProject(slug: string, opts: { withNearby?: boolean } = {}): Promise<ProjectDetail | null> {
  const base = await loadProject(slug);
  if (!base) return null;
  const nearby = opts.withNearby !== false && base.lat != null && base.lng != null && !isAreaPin(base.locationAccuracyM) ? await nearbyCached(base.lat, base.lng) : [];
  return { ...base, nearby };
}

const nearbyCached = cache((lat: number, lng: number) => nearbyInfra(lat, lng));

const loadProject = cache(async (slug: string): Promise<Omit<ProjectDetail, "nearby"> | null> => {
  const [row] = await query<CardRow & {
    address: string | null; description: string | null; earliest: string | null; location_accuracy_m: number | null;
    confidence: string; last_verified_at: string | null; price_max_inr: number | null; district_slug: string | null; taluka_slug: string | null;
    loc_source_name: string | null;
  }>(
    `SELECT ${CARD_SELECT}, p.address, p.description, DATE_FORMAT(p.earliest_completion,'%Y-%m-%d') earliest, p.location_accuracy_m,
            p.confidence, p.last_verified_at, p.price_max_inr, di.slug district_slug, t.slug taluka_slug, ls.name loc_source_name
       FROM projects p LEFT JOIN developers d ON d.id = p.developer_id ${CARD_JOINS}
       LEFT JOIN sources ls ON ls.id = p.location_source_id
      WHERE p.slug = ? AND p.is_published = 1`,
    [slug],
  );
  if (!row) return null;
  const id = Number(row.id);
  const [regs, history, configs, locRef, media] = await Promise.all([
    query<{ rera_id: string; registered_name: string; status: string; project_type_raw: string | null; promoter_name_raw: string | null; rd: string | null; oc: string | null; pc: string | null; total_units: number | null; snap: string; qa_flags: string | null; sname: string; surl: string | null; attribution: string | null }>(
      `SELECT r.rera_id, r.registered_name, r.status, r.project_type_raw, r.promoter_name_raw,
              DATE_FORMAT(r.registration_date,'%Y-%m-%d') rd, DATE_FORMAT(r.original_completion,'%Y-%m-%d') oc,
              DATE_FORMAT(r.proposed_completion,'%Y-%m-%d') pc, r.total_units, DATE_FORMAT(r.snapshot_as_of,'%Y-%m-%d') snap, r.qa_flags,
              s.name sname, s.url surl, s.attribution
         FROM rera_registrations r JOIN sources s ON s.id = r.source_id WHERE r.project_id = ? ORDER BY r.registration_date`,
      [id],
    ),
    query<{ rera_id: string; field: string; old_value: string | null; new_value: string | null; snap: string }>(
      `SELECT h.rera_id, h.field, h.old_value, h.new_value, DATE_FORMAT(h.snapshot_as_of,'%Y-%m-%d') snap
         FROM registration_status_history h JOIN rera_registrations r ON r.rera_id = h.rera_id
        WHERE r.project_id = ? ORDER BY h.id DESC LIMIT 50`,
      [id],
    ),
    query<{ label: string; carpet_sqft_min: number | null; carpet_sqft_max: number | null; price_min_inr: number | null; price_max_inr: number | null; confidence: string; source_ref: string | null; retrieved_at: string }>(
      "SELECT label, carpet_sqft_min, carpet_sqft_max, price_min_inr, price_max_inr, confidence, source_ref, retrieved_at FROM project_configurations WHERE project_id = ? ORDER BY bedrooms, label",
      [id],
    ),
    query<{ source_ref: string | null }>(
      "SELECT source_ref FROM field_provenance WHERE entity_type = 'project' AND entity_id = ? AND field_name = 'location' AND is_current = 1 ORDER BY id DESC LIMIT 1",
      [String(id)],
    ),
    // Only media with display rights (is_public is generated from the rights column).
    query<{ id: number; kind: string; storage_key: string | null; external_url: string | null; width: number | null; height: number | null; attribution: string | null; rights_holder: string | null; rights: string; permission_evidence_url: string | null; source_page_url: string | null; role: string; title: string | null; poster_key: string | null }>(
      // Videos still compressing are skipped; internal documents (price sheets, legal…) are never public.
      `SELECT m.id, m.kind, m.storage_key, m.external_url, m.width, m.height, m.attribution, m.rights_holder,
              m.rights, m.permission_evidence_url, m.source_page_url, pm.role, pm.title, m.poster_key
         FROM project_media pm JOIN media_assets m ON m.id = pm.media_id
        WHERE pm.project_id = ? AND m.is_public = 1 AND m.processing_status = 'ready'
          AND pm.role NOT IN ('price_sheet','payment_plan','legal','approval')
        ORDER BY m.is_primary DESC, pm.sort, m.id`,
      [id],
    ),
  ]);
  const { publicUrl } = await import("./storage");
  const addrs = await reraAddresses([id]);
  const card = toCard(row, addrs.get(id));
  const [badge] = await projectBadges([id]);
  return {
    ...card,
    media: media.map((m) => ({
      id: Number(m.id), kind: m.kind, url: m.storage_key ? publicUrl(m.storage_key) : (m.external_url ?? ""),
      width: m.width, height: m.height, attribution: m.attribution, rightsHolder: m.rights_holder,
      // Open-licence images (CC BY / BY-SA, public domain) link their licence and source page, as the licence asks.
      licenceUrl: openLicence(m.rights) ? httpUrlOrNull(m.permission_evidence_url) : null,
      sourcePageUrl: openLicence(m.rights) ? httpUrlOrNull(m.source_page_url) : null,
      role: m.role, title: m.title, posterUrl: m.poster_key ? publicUrl(m.poster_key) : null,
    })),
    rawAddress: row.address,
    approximate: card.lat != null ? approximateLabel(row.location_accuracy_m) : null,
    reraAddress: addrs.get(id) ?? null,
    badge: badge ? { ini: badge.ini, logo: badge.logo } : { ini: developerInitials(card.developer, card.name), logo: null },
    description: row.description,
    earliestCompletion: row.earliest,
    locationAccuracyM: row.location_accuracy_m,
    locationSourceRef: locRef[0]?.source_ref ?? null,
    locationSourceName: row.loc_source_name,
    confidence: row.confidence,
    lastVerifiedAt: row.last_verified_at,
    priceMax: row.price_max_inr == null ? null : Number(row.price_max_inr),
    districtSlug: row.district_slug,
    talukaSlug: row.taluka_slug,
    registrations: regs.map((r) => ({
      reraId: r.rera_id, registeredName: r.registered_name, status: r.status, projectTypeRaw: r.project_type_raw, promoter: r.promoter_name_raw,
      registrationDate: r.rd, originalCompletion: r.oc, proposedCompletion: r.pc, totalUnits: r.total_units == null ? null : Number(r.total_units),
      snapshotAsOf: r.snap, qaFlags: r.qa_flags, sourceName: r.sname, sourceUrl: r.surl, attribution: r.attribution,
    })),
    history: history.map((h) => ({ reraId: h.rera_id, field: h.field, oldValue: h.old_value, newValue: h.new_value, snapshotAsOf: h.snap })),
    configurations: configs.map((c) => ({
      label: c.label, carpetMin: c.carpet_sqft_min, carpetMax: c.carpet_sqft_max,
      priceMin: c.price_min_inr == null ? null : Number(c.price_min_inr), priceMax: c.price_max_inr == null ? null : Number(c.price_max_inr),
      confidence: c.confidence, sourceRef: c.source_ref, retrievedAt: c.retrieved_at,
    })),
  };
});

/** Up to 4 projects by slug (/compare). No nearby-infrastructure lookup (compare does not show it). Unredacted. */
export async function getProjectsBySlugs(slugs: string[]): Promise<ProjectDetail[]> {
  const out: ProjectDetail[] = [];
  for (const s of slugs.slice(0, 4)) {
    const p = await getProject(s, { withNearby: false });
    if (p) out.push(p);
  }
  return out;
}
