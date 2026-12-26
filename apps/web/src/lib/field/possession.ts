import "server-only";
import { writeAudit } from "../audit";
import { execute, query } from "../db";

/**
 * Possession and soft-possession dates per project (owner request 2026-12-16). STAFF ONLY: shown in the admin, on
 * the project page for signed-in staff and in the offline app; never on a public surface or API.
 * Soft possession = keys / fit-out access before the formal possession date.
 */
export type Possession = { possessionDate: string | null; softPossessionDate: string | null; updatedAt: string | null; updatedBy: string | null };

/** "2027-06-30" → itself; "" / null → null; anything else → throws. Pure (exported for tests). */
export function parseDay(raw: unknown, label: string): string | null {
  const s = String(raw ?? "").trim();
  if (!s) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  const d = m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])) : null;
  if (!m || !d || d.getUTCMonth() !== +m[2] - 1 || +m[1] < 2000 || +m[1] > 2100) throw new Error(`${label}: choose a valid date.`);
  return s;
}

export async function getPossession(projectId: number): Promise<Possession> {
  const [r] = await query<{ pd: string | null; spd: string | null; at: string | null; who: string | null }>(
    `SELECT DATE_FORMAT(p.possession_date, '%Y-%m-%d') pd, DATE_FORMAT(p.soft_possession_date, '%Y-%m-%d') spd,
            DATE_FORMAT(p.possession_updated_at, '%Y-%m-%d %H:%i') at, COALESCE(u.full_name, u.email, u.phone) who
       FROM projects p LEFT JOIN users u ON u.id = p.possession_updated_by WHERE p.id = ?`,
    [projectId],
  );
  return { possessionDate: r?.pd ?? null, softPossessionDate: r?.spd ?? null, updatedAt: r?.at ?? null, updatedBy: r?.who ?? null };
}

export async function setPossession(projectId: number, possessionDate: string | null, softPossessionDate: string | null, userId: number): Promise<void> {
  const before = await getPossession(projectId);
  const res = await execute(
    `UPDATE projects SET possession_date = ?, soft_possession_date = ?, possession_updated_by = ?, possession_updated_at = UTC_TIMESTAMP() WHERE id = ?`,
    [possessionDate, softPossessionDate, userId, projectId],
  );
  if (res.affectedRows !== 1) throw new Error("Unknown project.");
  await writeAudit(null, userId, "project.set_possession", "project", projectId, {
    before: { possessionDate: before.possessionDate, softPossessionDate: before.softPossessionDate },
    after: { possessionDate, softPossessionDate },
  });
}
