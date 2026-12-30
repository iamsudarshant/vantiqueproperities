/**
 * Auto-apply location candidates without manual review (owner decision 2026-11-17: "don't wait for admin approval").
 *
 * Safety rules (kept even in auto mode):
 *  - only projects whose location is still pending (a verified/indicative pin is never replaced),
 *  - only candidates with score >= MIN (default 0.70; AUTO_APPROVE_MIN_SCORE or --min=0.x),
 *  - only when the project has exactly ONE pending candidate (competing candidates stay for review),
 *  - applied as "geocoded" (shown publicly as "Location indicative"), with provenance + audit log,
 *    actor = the first ADMIN_EMAILS account.
 *
 *   npm run locations:auto-approve [-- --min=0.85] [-- --dry-run]
 */
import type { RowDataPacket } from "../src/lib/pg-compat";
import { pool } from "../src/lib/db";
import { approveCandidate } from "../src/lib/locations";
import { needsPinSql } from "../src/lib/area-pin";

async function main() {
  const minArg = process.argv.find((a) => a.startsWith("--min="))?.slice(6);
  const min = Number(minArg ?? process.env.AUTO_APPROVE_MIN_SCORE ?? 0.7);
  if (!(min >= 0.5 && min <= 1)) throw new Error("--min must be between 0.5 and 1.0 (auto mode refuses lower scores)");
  const dry = process.argv.includes("--dry-run");

  const admins = (process.env.ADMIN_EMAILS ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  const [actors] = await pool().query<RowDataPacket[]>(
    `SELECT id, email FROM users WHERE role = 'admin' AND is_active = 1 ${admins.length ? "AND email IN (?)" : ""} ORDER BY id LIMIT 1`,
    admins.length ? [admins] : [],
  );
  if (!actors[0]) throw new Error("No active admin user to record as the approver. Sign in once with an ADMIN_EMAILS address.");
  const actor = Number(actors[0].id);

  const [rows] = await pool().query<RowDataPacket[]>(
    `SELECT c.id, c.project_id, c.score, c.method, c.source_ref
       FROM location_candidates c JOIN projects p ON p.id = c.project_id
      WHERE c.status = 'pending' AND c.score >= ? AND ${needsPinSql()}
        AND (SELECT COUNT(*) FROM location_candidates c2 WHERE c2.project_id = c.project_id AND c2.status = 'pending') = 1
      ORDER BY c.score DESC`,
    [min],
  );
  console.log(`${rows.length} candidate(s) eligible (score >= ${min}, single pending candidate, project without its own pin).`);
  if (dry) return;

  let applied = 0, failed = 0;
  for (const r of rows) {
    try {
      await approveCandidate(Number(r.id), actor);
      applied++;
    } catch (e) {
      failed++;
      console.warn(`  skip #${r.id}: ${e instanceof Error ? e.message : e}`);
    }
  }
  await pool().query(
    "INSERT INTO audit_log (actor_id, action, entity_type, entity_id, diff_json) VALUES (?, 'location.auto_approve_run', 'location_candidates', NULL, ?)",
    [actor, JSON.stringify({ min, applied, failed, reason: "owner instruction 2026-11-17: apply without manual review" })],
  );
  const [[left]] = await pool().query<RowDataPacket[]>(
    "SELECT SUM(status='pending') pending, (SELECT COUNT(*) FROM projects WHERE location_status <> 'pending') located FROM location_candidates",
  );
  console.log(`Applied ${applied}, failed ${failed}. Projects with a location now: ${left.located}. Candidates still pending (low score or competing): ${left.pending}.`);
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => pool().end());
