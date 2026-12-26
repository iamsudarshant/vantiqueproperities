import "server-only";
import { execute, query } from "./db";
import { areaRankSql } from "./area-rank";

/** MahaRERA address text per project (street + locality from rera_project_details) plus projects.address. */
const ADDRESS_JOIN = `LEFT JOIN (
    SELECT rr.project_id, GROUP_CONCAT(CONCAT_WS(' ', x.street, x.locality) SEPARATOR ' ') txt
      FROM rera_registrations rr JOIN rera_project_details x ON x.rera_id = rr.rera_id
     GROUP BY rr.project_id
  ) ra ON ra.project_id = p0.id`;

/**
 * Recomputes projects.area_rank (migration 028). With `projectIds`, only those rows; with `onlyMissing`, only rows
 * still NULL (new imports, edited addresses). Returns the number of rows updated.
 */
export async function refreshAreaRanks(opts: { projectIds?: number[]; onlyMissing?: boolean } = {}): Promise<number> {
  const r = areaRankSql("CONCAT_WS(' ', ra.txt, p.address)", "p.pincode", "p.name");
  // Postgres has no UPDATE … JOIN: join a second copy of projects (p0) in FROM, matched on the primary key.
  const where: string[] = ["p0.id = p.id"];
  const params: unknown[] = [...r.params];
  if (opts.projectIds) {
    if (!opts.projectIds.length) return 0;
    where.push(`p.id IN (${opts.projectIds.map(() => "?").join(",")})`);
    params.push(...opts.projectIds);
  }
  if (opts.onlyMissing) where.push("p.area_rank IS NULL");
  const res = await execute(
    `UPDATE projects p SET area_rank = ${r.sql} FROM projects p0 ${ADDRESS_JOIN} WHERE ${where.join(" AND ")}`,
    params,
  );
  return res.affectedRows;
}

/** Marks projects for recomputation (their address, name or pincode changed). */
export async function invalidateAreaRank(projectId: number): Promise<void> {
  await execute("UPDATE projects SET area_rank = NULL WHERE id = ?", [projectId]);
}

/**
 * Fills NULL ranks before a list query (a cheap probe on ix_projects_pub_area; the update runs only when new or
 * edited projects exist). Returns false when the column does not exist yet (migration 028 not applied), so callers
 * can fall back to the previous order.
 */
export async function ensureAreaRanks(): Promise<boolean> {
  try {
    const [row] = await query<{ id: number }>("SELECT id FROM projects WHERE is_published = 1 AND area_rank IS NULL LIMIT 1");
    if (row) await refreshAreaRanks({ onlyMissing: true });
    return true;
  } catch (e) {
    if ((e as { code?: string }).code === "ER_BAD_FIELD_ERROR") {
      console.warn("[area-rank] projects.area_rank is missing: run `npm run db:migrate` (028). Falling back to the plain order.");
      return false;
    }
    throw e;
  }
}
