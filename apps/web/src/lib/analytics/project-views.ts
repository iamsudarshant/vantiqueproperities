import "server-only";
import { execute, query } from "../db";
import { env } from "../env";
import { istToday } from "../crm/options";
import { dailySeries, signedInMarkerKey, viewIncrements, visitorHash, weeklySeries, windowTotals, type DailyRow } from "./view-filter";

/**
 * Project page-view storage (migration 038). Counting rules and exclusions are in view-filter.ts and the beacon
 * route (/api/track/project-view); this module only writes the aggregate and reads it back for the admin section.
 */

declare global {
  var __vpViewsPrunedDay: string | undefined;
}

/** Drops de-duplication rows from earlier IST days, at most once per process per day. Never throws. */
async function pruneSeen(today: string): Promise<void> {
  if (globalThis.__vpViewsPrunedDay === today) return;
  globalThis.__vpViewsPrunedDay = today;
  await execute("DELETE FROM project_view_seen WHERE day < ?", [today]).catch((e) => {
    globalThis.__vpViewsPrunedDay = undefined;
    console.error("[views] prune", e);
  });
}

/**
 * Records one counted view of a published project.
 *  - `visitorKey` (view-filter.ts visitorKey): "c:<visitor cookie>" whenever the browser sent one (also when signed
 *    in: the cookie survives signing in, so a visitor who browses signed out and then signs in stays one visitor),
 *    else "u:<user id>". `null` = aggregate-only view (Do Not Track / Global Privacy Control, view-filter.ts
 *    privacyOptOut): only `views` grows and nothing at all is written to the seen-set.
 *  - `userId`: the signed-in customer, or null.
 * Up to three atomic INSERT IGNOREs into today's seen-set (the key, the user alias, the signed-in marker; see
 * view-filter.ts viewIncrements for the rule) and one upsert of the daily row. Concurrent beacons cannot double-count.
 */
export async function recordProjectView(
  projectId: number,
  visitorKey: string | null,
  userId: number | null,
  now: Date = new Date(),
): Promise<{ unique: boolean }> {
  const day = istToday(now);
  let inc: ReturnType<typeof viewIncrements> = { unique: 0, signedIn: 0 };
  if (visitorKey) {
    const secret = env().AUTH_SECRET;
    const add = async (key: string) =>
      (await execute("INSERT IGNORE INTO project_view_seen (day, project_id, visitor_hash) VALUES (?, ?, ?)", [
        day, projectId, visitorHash(secret, day, key),
      ])).affectedRows === 1;
    const keyNew = await add(visitorKey);
    if (userId != null) {
      const userKey = `u:${userId}`;
      const userNew = userKey === visitorKey ? keyNew : await add(userKey);
      const markerNew = await add(signedInMarkerKey(visitorKey));
      inc = viewIncrements({ keyNew, signedIn: true, userNew, markerNew });
    } else inc = viewIncrements({ keyNew, signedIn: false });
  }
  await execute(
    `INSERT INTO project_view_daily (project_id, day, views, unique_visitors, signed_in_visitors) VALUES (?, ?, 1, ?, ?)
     ON DUPLICATE KEY UPDATE views = views + 1, unique_visitors = unique_visitors + VALUES(unique_visitors),
                             signed_in_visitors = signed_in_visitors + VALUES(signed_in_visitors)`,
    [projectId, day, inc.unique, inc.signedIn],
  );
  if (visitorKey) void pruneSeen(day);
  return { unique: inc.unique === 1 };
}

/** Published project id for a beacon (null when missing or unpublished). */
export async function publishedProjectId(id: number): Promise<number | null> {
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  const [r] = await query<{ id: number }>("SELECT id FROM projects WHERE id = ? AND is_published = 1", [id]);
  return r ? Number(r.id) : null;
}

export type ProjectViewStats = {
  totals: ReturnType<typeof windowTotals>;
  daily: ReturnType<typeof dailySeries>;
  weekly: ReturnType<typeof weeklySeries>;
  allTime: { views: number; unique: number; since: string | null };
};

/** Views for the admin section: last 7/30/90 days, a 30-day daily series, 13 weekly buckets and all-time totals. */
export async function projectViewStats(projectId: number, now: Date = new Date()): Promise<ProjectViewStats> {
  const today = istToday(now);
  const [rows, [all]] = await Promise.all([
    query<DailyRow>(
      "SELECT day, views, unique_visitors, signed_in_visitors FROM project_view_daily WHERE project_id = ? AND day > ? - INTERVAL 91 DAY ORDER BY day",
      [projectId, today],
    ),
    query<{ views: number | null; uniq: number | null; since: string | null }>(
      "SELECT SUM(views) views, SUM(unique_visitors) uniq, MIN(day) since FROM project_view_daily WHERE project_id = ?",
      [projectId],
    ),
  ]);
  const series91 = dailySeries(rows, today, 91);
  return {
    totals: windowTotals(rows, today),
    daily: series91.slice(-30),
    weekly: weeklySeries(series91).slice(-13),
    allTime: { views: Number(all?.views ?? 0), unique: Number(all?.uniq ?? 0), since: all?.since ?? null },
  };
}
