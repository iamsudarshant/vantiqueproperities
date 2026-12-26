import "server-only";
import { query } from "./db";
import { displayName } from "./format";

export type DeveloperSummary = { slug: string; name: string; projects: number; active: number; units: number | null; groupName: string | null; groupSlug: string | null };

export async function getDeveloper(slug: string) {
  // Brand groups (brand_groups) are shown only through a CONFIRMED link (lib/developer-directory
  // confirmedBrandOfPromoter); here only non-brand groups (legal-entity spelling variants) are returned.
  const [d] = await query<{ id: number; legal_name: string; slug: string; group_name: string | null; group_slug: string | null; website: string | null }>(
    `SELECT d.id, d.legal_name, d.slug, IF(b.group_id IS NULL, g.name, NULL) group_name, IF(b.group_id IS NULL, g.slug, NULL) group_slug,
            IF(b.group_id IS NULL, g.website, NULL) website
       FROM developers d LEFT JOIN developer_groups g ON g.id = d.group_id LEFT JOIN brand_groups b ON b.group_id = d.group_id
      WHERE d.slug = ?`,
    [slug],
  );
  if (!d) return null;
  const [stats] = await query<{ n: number; active: number; completed: number; lapsed: number; units: number | null; districts: string | null }>(
    `SELECT COUNT(*) n, SUM(p.derived_status IN ('ongoing','ongoing_extended')) active, SUM(p.derived_status = 'completed') completed,
            SUM(p.derived_status IN ('lapsed','deregistered')) lapsed, SUM(p.total_units) units,
            GROUP_CONCAT(DISTINCT di.name ORDER BY di.sort_order SEPARATOR ', ') districts
       FROM projects p LEFT JOIN geo_areas di ON di.id = p.district_id WHERE p.developer_id = ? AND p.is_published = 1`,
    [d.id],
  );
  return {
    id: Number(d.id), slug: d.slug, name: displayName(d.legal_name), legalName: d.legal_name,
    groupName: d.group_name, groupSlug: d.group_slug, website: d.website,
    projects: Number(stats?.n ?? 0), active: Number(stats?.active ?? 0), completed: Number(stats?.completed ?? 0),
    lapsed: Number(stats?.lapsed ?? 0), units: stats?.units == null ? null : Number(stats.units), districts: stats?.districts ?? "",
  };
}

export async function listDevelopers(opts: { q?: string; page?: number; pageSize?: number }) {
  const page = Math.max(1, opts.page ?? 1), size = opts.pageSize ?? 60;
  const params: unknown[] = [];
  let where = "1=1";
  if (opts.q) {
    where = "d.legal_name LIKE ?";
    params.push(`%${opts.q.replace(/[%_\\]/g, "\\$&")}%`);
  }
  const rows = await query<{ slug: string; legal_name: string; n: number; active: number }>(
    `SELECT d.slug, d.legal_name, COUNT(p.id) n, SUM(p.derived_status IN ('ongoing','ongoing_extended')) active
       FROM developers d JOIN projects p ON p.developer_id = d.id AND p.is_published = 1
      WHERE ${where} GROUP BY d.id ORDER BY active DESC, n DESC, d.legal_name LIMIT ? OFFSET ?`,
    [...params, size + 1, (page - 1) * size],
  );
  return {
    items: rows.slice(0, size).map((r) => ({ slug: r.slug, name: displayName(r.legal_name), projects: Number(r.n), active: Number(r.active) })),
    hasMore: rows.length > size,
    page,
  };
}

export async function getArea(districtSlug: string, childSlug?: string) {
  const [d] = await query<{ id: number; name: string; slug: string }>(
    "SELECT id, name, slug FROM geo_areas WHERE level = 'district' AND slug = ? AND is_published = 1",
    [districtSlug],
  );
  if (!d) return null;
  let child: { id: number; name: string; slug: string; level: string } | undefined;
  if (childSlug) {
    [child] = await query<{ id: number; name: string; slug: string; level: string }>(
      "SELECT id, name, slug, level FROM geo_areas WHERE parent_id = ? AND slug = ? AND is_published = 1",
      [d.id, childSlug],
    );
    if (!child) return null;
  }
  const areaCol = child ? "p.taluka_id" : "p.district_id";
  const areaId = child ? child.id : d.id;
  const [stats] = await query<{ n: number; ongoing: number; extended: number; completed: number; lapsed: number; located: number; units: number | null; devs: number }>(
    `SELECT COUNT(*) n, SUM(p.derived_status='ongoing') ongoing, SUM(p.derived_status='ongoing_extended') extended,
            SUM(p.derived_status='completed') completed, SUM(p.derived_status IN ('lapsed','deregistered')) lapsed,
            SUM(p.location_status <> 'pending') located,
            SUM(CASE WHEN p.derived_status IN ('ongoing','ongoing_extended') THEN p.total_units END) units,
            COUNT(DISTINCT p.developer_id) devs
       FROM projects p WHERE p.is_published = 1 AND ${areaCol} = ?`,
    [areaId],
  );
  const children = child
    ? []
    : await query<{ name: string; slug: string; level: string; active: number }>(
        `SELECT a.name, a.slug, a.level,
                (SELECT COUNT(*) FROM projects p WHERE p.taluka_id = a.id AND p.is_published = 1 AND p.derived_status IN ('ongoing','ongoing_extended')) active
           FROM geo_areas a WHERE a.parent_id = ? AND a.is_published = 1 ORDER BY a.sort_order, a.name`,
        [d.id],
      );
  const topDevs = await query<{ slug: string; legal_name: string; n: number }>(
    `SELECT dv.slug, dv.legal_name, COUNT(*) n FROM projects p JOIN developers dv ON dv.id = p.developer_id
      WHERE p.is_published = 1 AND p.derived_status IN ('ongoing','ongoing_extended') AND ${areaCol} = ?
      GROUP BY dv.id ORDER BY n DESC, dv.legal_name LIMIT 10`,
    [areaId],
  );
  return {
    district: { name: d.name, slug: d.slug },
    child: child ? { name: child.name, slug: child.slug, level: child.level } : null,
    stats: {
      total: Number(stats?.n ?? 0), ongoing: Number(stats?.ongoing ?? 0), extended: Number(stats?.extended ?? 0), completed: Number(stats?.completed ?? 0),
      lapsed: Number(stats?.lapsed ?? 0), located: Number(stats?.located ?? 0), activeUnits: stats?.units == null ? null : Number(stats.units), developers: Number(stats?.devs ?? 0),
    },
    children: children.map((c) => ({ name: c.name, slug: c.slug, level: c.level, active: Number(c.active) })),
    topDevelopers: topDevs.map((t) => ({ slug: t.slug, name: displayName(t.legal_name), active: Number(t.n) })),
  };
}

/** Published districts with ongoing / total published project counts (one grouped query, no N+1). */
export async function listDistricts() {
  const rows = await query<{ name: string; slug: string; total: number; active: number }>(
    `SELECT a.name, a.slug, COUNT(p.id) total, COALESCE(SUM(p.derived_status IN ('ongoing','ongoing_extended')), 0) active
       FROM geo_areas a LEFT JOIN projects p ON p.district_id = a.id AND p.is_published = 1
      WHERE a.level = 'district' AND a.is_published = 1
      GROUP BY a.id, a.name, a.slug, a.sort_order ORDER BY a.sort_order, a.name`,
  );
  return rows.map((r) => ({ name: r.name, slug: r.slug, total: Number(r.total), active: Number(r.active) }));
}
