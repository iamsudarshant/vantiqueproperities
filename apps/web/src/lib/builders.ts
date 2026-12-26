import "server-only";
import { query } from "./db";
import { displayName } from "./format";
import { PAGE_SIZE, projectCardsByIds, type ProjectCard } from "./projects";

/**
 * Builders section (migration 031): brands with their own website, and the MahaRERA projects each site lists  - 
 * also those registered by a different legal promoter. A project listed by 2+ builders is a partnership /
 * partial development.
 */

export const BUILDER_TABS = ["ongoing", "completed", "all"] as const;
export type BuilderTab = (typeof BUILDER_TABS)[number];

/** Builder's own label first; MahaRERA status when the website does not say. */
const ONGOING_SQL = "(bp.site_status IN ('ongoing','upcoming') OR (bp.site_status IS NULL AND p.derived_status IN ('ongoing','ongoing_extended')))";
const COMPLETED_SQL = "(bp.site_status = 'completed' OR (bp.site_status IS NULL AND p.derived_status = 'completed'))";
const TAB_SQL: Record<BuilderTab, string> = { ongoing: ONGOING_SQL, completed: COMPLETED_SQL, all: "1=1" };

export type BuilderCard = {
  id: number; name: string; slug: string; website: string; projects: number; ongoing: number; completed: number; partnerships: number; knownFor: string[];
};

export async function listBuilders(opts: { q?: string | null; letter?: string | null; page: number }): Promise<{ items: BuilderCard[]; total: number; page: number; pageSize: number }> {
  const where = ["b.is_published = 1", "p.is_published = 1"];
  const params: unknown[] = [];
  if (opts.q) {
    const like = `%${opts.q.replace(/[%_\\]/g, "\\$&")}%`;
    where.push("(b.name LIKE ? OR b.host LIKE ? OR EXISTS (SELECT 1 FROM builder_projects bq JOIN projects pq ON pq.id = bq.project_id WHERE bq.builder_id = b.id AND pq.name LIKE ?))");
    params.push(like, like, like);
  }
  if (opts.letter === "#") where.push("b.name REGEXP '^[^A-Za-z]'");
  else if (opts.letter) { where.push("b.name LIKE ?"); params.push(`${opts.letter}%`); }
  const base = `FROM builders b JOIN builder_projects bp ON bp.builder_id = b.id JOIN projects p ON p.id = bp.project_id WHERE ${where.join(" AND ")}`;
  const [[count], rows] = await Promise.all([
    query<{ n: number }>(`SELECT COUNT(DISTINCT b.id) n ${base}`, params),
    query<{ id: number; name: string; slug: string; website: string; projects: number; ongoing: number; completed: number; partnerships: number }>(
      `SELECT b.id, b.name, b.slug, b.website, COUNT(*) projects, SUM(${ONGOING_SQL}) ongoing, SUM(${COMPLETED_SQL}) completed,
              SUM(EXISTS (SELECT 1 FROM builder_projects o WHERE o.project_id = bp.project_id AND o.builder_id <> b.id)) partnerships
         ${base} GROUP BY b.id ORDER BY COUNT(*) DESC, b.name LIMIT ? OFFSET ?`,
      [...params, PAGE_SIZE, (opts.page - 1) * PAGE_SIZE],
    ),
  ]);
  const ids = rows.map((r) => Number(r.id));
  const known = ids.length
    ? await query<{ builder_id: number; name: string }>(
        `SELECT bp.builder_id, p.name FROM builder_projects bp JOIN projects p ON p.id = bp.project_id
          WHERE p.is_published = 1 AND bp.builder_id IN (${ids.map(() => "?").join(",")}) ORDER BY bp.builder_id, p.total_units IS NULL, p.total_units DESC`,
        ids,
      )
    : [];
  const knownBy = new Map<number, string[]>();
  for (const k of known) {
    const list = knownBy.get(Number(k.builder_id)) ?? [];
    if (list.length < 3) list.push(displayName(k.name));
    knownBy.set(Number(k.builder_id), list);
  }
  return {
    items: rows.map((r) => ({
      id: Number(r.id), name: r.name, slug: r.slug, website: r.website, projects: Number(r.projects), ongoing: Number(r.ongoing ?? 0),
      completed: Number(r.completed ?? 0), partnerships: Number(r.partnerships ?? 0), knownFor: knownBy.get(Number(r.id)) ?? [],
    })),
    total: Number(count?.n ?? 0), page: opts.page, pageSize: PAGE_SIZE,
  };
}

export type BuilderDetail = BuilderCard & {
  checkedAt: string; host: string; differentPromoter: number; units: number;
  developer: { name: string; slug: string } | null;
  partners: { name: string; slug: string; shared: number }[];
};

export async function getBuilder(slug: string): Promise<BuilderDetail | null> {
  const [b] = await query<{ id: number; name: string; slug: string; website: string; host: string; checked_at: string; group_name: string | null; group_slug: string | null }>(
    `SELECT b.id, b.name, b.slug, b.website, b.host, DATE_FORMAT(b.checked_at, '%Y-%m-%d') checked_at, g.name group_name, g.slug group_slug
       FROM builders b LEFT JOIN developer_groups g ON g.id = b.developer_group_id WHERE b.slug = ? AND b.is_published = 1`,
    [slug],
  );
  if (!b) return null;
  const [[s], partners] = await Promise.all([
    query<{ projects: number; ongoing: number; completed: number; diff: number; units: number; partnerships: number }>(
      `SELECT COUNT(*) projects, SUM(${ONGOING_SQL}) ongoing, SUM(${COMPLETED_SQL}) completed, SUM(bp.relation = 'different_promoter') diff,
              SUM(COALESCE(p.total_units, 0)) units,
              SUM(EXISTS (SELECT 1 FROM builder_projects o WHERE o.project_id = bp.project_id AND o.builder_id <> bp.builder_id)) partnerships
         FROM builder_projects bp JOIN projects p ON p.id = bp.project_id WHERE bp.builder_id = ? AND p.is_published = 1`,
      [b.id],
    ),
    query<{ name: string; slug: string; shared: number }>(
      `SELECT ob.name, ob.slug, COUNT(*) shared FROM builder_projects bp
         JOIN builder_projects o ON o.project_id = bp.project_id AND o.builder_id <> bp.builder_id
         JOIN builders ob ON ob.id = o.builder_id AND ob.is_published = 1
         JOIN projects p ON p.id = bp.project_id AND p.is_published = 1
        WHERE bp.builder_id = ? GROUP BY ob.id ORDER BY shared DESC, ob.name`,
      [b.id],
    ),
  ]);
  return {
    id: Number(b.id), name: b.name, slug: b.slug, website: b.website, host: b.host, checkedAt: b.checked_at,
    projects: Number(s?.projects ?? 0), ongoing: Number(s?.ongoing ?? 0), completed: Number(s?.completed ?? 0), partnerships: Number(s?.partnerships ?? 0),
    differentPromoter: Number(s?.diff ?? 0), units: Number(s?.units ?? 0), knownFor: [],
    developer: b.group_slug ? { name: b.group_name ?? b.group_slug, slug: b.group_slug } : null,
    partners: partners.map((p) => ({ name: p.name, slug: p.slug, shared: Number(p.shared) })),
  };
}

export type BuilderProject = {
  card: ProjectCard; relation: "own_promoter" | "name_match" | "different_promoter"; siteStatus: string | null; reraIds: string;
  evidenceUrl: string; promoter: string | null; promoterSlug: string | null; partners: { name: string; slug: string }[];
};

export async function listBuilderProjects(builderId: number, tab: BuilderTab, page: number): Promise<{ items: BuilderProject[]; total: number; page: number; pageSize: number }> {
  const where = `bp.builder_id = ? AND p.is_published = 1 AND ${TAB_SQL[tab]}`;
  const [[count], rows] = await Promise.all([
    query<{ n: number }>(`SELECT COUNT(*) n FROM builder_projects bp JOIN projects p ON p.id = bp.project_id WHERE ${where}`, [builderId]),
    query<{ project_id: number; relation: BuilderProject["relation"]; site_status: string | null; rera_ids: string; evidence_url: string; promoter: string | null; promoter_slug: string | null }>(
      `SELECT bp.project_id, bp.relation, bp.site_status, bp.rera_ids, bp.evidence_url, d.legal_name promoter, d.slug promoter_slug
         FROM builder_projects bp JOIN projects p ON p.id = bp.project_id LEFT JOIN developers d ON d.id = p.developer_id
        WHERE ${where} ORDER BY ${ONGOING_SQL} DESC, p.latest_completion IS NULL, p.latest_completion DESC, p.name LIMIT ? OFFSET ?`,
      [builderId, PAGE_SIZE, (page - 1) * PAGE_SIZE],
    ),
  ]);
  const ids = rows.map((r) => Number(r.project_id));
  const [cards, partners] = await Promise.all([
    projectCardsByIds(ids),
    ids.length
      ? query<{ project_id: number; name: string; slug: string }>(
          `SELECT o.project_id, ob.name, ob.slug FROM builder_projects o JOIN builders ob ON ob.id = o.builder_id AND ob.is_published = 1
            WHERE o.builder_id <> ? AND o.project_id IN (${ids.map(() => "?").join(",")}) ORDER BY ob.name`,
          [builderId, ...ids],
        )
      : Promise.resolve([]),
  ]);
  const cardBy = new Map(cards.map((c) => [c.id, c]));
  const partnersBy = new Map<number, { name: string; slug: string }[]>();
  for (const p of partners) partnersBy.set(Number(p.project_id), [...(partnersBy.get(Number(p.project_id)) ?? []), { name: p.name, slug: p.slug }]);
  return {
    items: rows.flatMap((r) => {
      const card = cardBy.get(Number(r.project_id));
      return card ? [{
        card, relation: r.relation, siteStatus: r.site_status, reraIds: r.rera_ids, evidenceUrl: r.evidence_url,
        promoter: r.promoter ? displayName(r.promoter) : null, promoterSlug: r.promoter_slug, partners: partnersBy.get(Number(r.project_id)) ?? [],
      }] : [];
    }),
    total: Number(count?.n ?? 0), page, pageSize: PAGE_SIZE,
  };
}

/** Builders that list this project on their website (project page). Empty if migration 031 is not applied. */
export async function buildersOfProject(projectId: number): Promise<{ name: string; slug: string; evidenceUrl: string; checkedAt: string }[]> {
  try {
    return await query<{ name: string; slug: string; evidenceUrl: string; checkedAt: string }>(
      `SELECT b.name, b.slug, bp.evidence_url evidenceUrl, DATE_FORMAT(bp.checked_at, '%Y-%m-%d') checkedAt
         FROM builder_projects bp JOIN builders b ON b.id = bp.builder_id AND b.is_published = 1
        WHERE bp.project_id = ? ORDER BY b.name`,
      [projectId],
    );
  } catch {
    return [];
  }
}
