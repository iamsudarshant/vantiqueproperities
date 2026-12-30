/**
 * Owner-approved bulk apply of PENDING location candidates (decision 2026-11-17: "apply pending candidates rather
 * than waiting for manual review"), keeping a safety floor. Per project whose location is still pending:
 *
 *   - candidates: pending, score ≥ 0.50 (--min), and NOT
 *       · a locality / pincode / place-name match (evidence guard "locality", centroid-only),
 *       · outside the registered taluka/district (geoverify boundary.insideLocal = false / insideDistrict = false),
 *       · pincode area contradicted (geoverify boundary.pincode.status = 'inconsistent');
 *   - one eligible candidate → apply it;
 *   - several: apply the best when every other eligible one is within 250 m of it (merged: the others become
 *     'superseded' through approveCandidate), or when it beats the runner-up by ≥ 0.15; otherwise leave all pending.
 *
 * Applied through approveCandidate (location_status 'geocoded' = shown as "Location indicative", provenance +
 * audit) with actor = the first ADMIN_EMAILS admin, plus one audit_log row for the run.
 *
 *   npx tsx --conditions=react-server --env-file=.env.local scripts/geoverify-apply-pending.ts [--dry-run] [--min=0.5]
 */
import { writeFileSync } from "node:fs";
import path from "node:path";
import type { RowDataPacket } from "../src/lib/pg-compat";
import { pool } from "../src/lib/db";
import { distanceM } from "../src/lib/geo/osm-match";
import { decidePending, type PendingCand } from "../src/lib/geoverify/apply";
import { GEOVERIFY_DIR } from "../src/lib/geoverify/paths";
import { approveCandidate } from "../src/lib/locations";
import { needsPinSql } from "../src/lib/area-pin";

const REASON = "owner approved bulk apply 2026-11-17";

async function main() {
  const dry = process.argv.includes("--dry-run");
  const min = Number(process.argv.find((a) => a.startsWith("--min="))?.slice(6) ?? 0.5);
  if (!(min >= 0.5 && min <= 1)) throw new Error("--min must be between 0.5 and 1.0");
  const admins = (process.env.ADMIN_EMAILS ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  const [actors] = await pool().query<RowDataPacket[]>(
    `SELECT id FROM users WHERE role = 'admin' AND is_active = 1 ${admins.length ? "AND email IN (?)" : ""} ORDER BY id LIMIT 1`,
    admins.length ? [admins] : [],
  );
  if (!actors[0]) throw new Error("No active admin user to record as the approver.");
  const actor = Number(actors[0].id);

  const [rows] = await pool().query<RowDataPacket[]>(
    `SELECT c.id, c.project_id, c.lat, c.lng, c.score, c.evidence_json, p.name
       FROM location_candidates c JOIN projects p ON p.id = c.project_id
      WHERE c.status = 'pending' AND ${needsPinSql()} ORDER BY c.project_id, c.score DESC`,
  );
  const byProject = new Map<number, { name: string; cands: PendingCand[] }>();
  for (const r of rows) {
    const e = r.evidence_json ? (JSON.parse(String(r.evidence_json)) as Record<string, unknown>) : {};
    const entry = byProject.get(Number(r.project_id)) ?? { name: String(r.name), cands: [] };
    entry.cands.push({ id: Number(r.id), lat: Number(r.lat), lng: Number(r.lng), score: Number(r.score), evidence: e });
    byProject.set(Number(r.project_id), entry);
  }

  const applied: Array<{ projectId: number; name: string; candidateId: number; score: number; rule: string }> = [];
  const left: Array<{ projectId: number; name: string; reason: string }> = [];
  for (const [pid, { name, cands }] of byProject) {
    const d = decidePending(cands, min, distanceM);
    if (d.apply == null) {
      left.push({ projectId: pid, name, reason: d.reason });
      continue;
    }
    if (!dry) {
      try {
        await approveCandidate(d.apply.id, actor);
      } catch (e) {
        left.push({ projectId: pid, name, reason: `approve failed: ${e instanceof Error ? e.message : e}` });
        continue;
      }
    }
    applied.push({ projectId: pid, name, candidateId: d.apply.id, score: d.apply.score, rule: d.reason });
  }
  if (!dry) {
    await pool().query(
      "INSERT INTO audit_log (actor_id, action, entity_type, entity_id, diff_json) VALUES (?, 'location.bulk_apply_pending', 'location_candidates', NULL, ?)",
      [actor, JSON.stringify({ reason: REASON, min, applied: applied.length, leftPending: left.length, candidateIds: applied.map((a) => a.candidateId) })],
    );
  }
  writeFileSync(path.join(GEOVERIFY_DIR, `apply-pending${dry ? "-dryrun" : ""}.json`), JSON.stringify({ reason: REASON, applied, left }, null, 1));
  const tally = (xs: Array<{ rule?: string; reason?: string }>, k: "rule" | "reason") =>
    xs.reduce<Record<string, number>>((a, x) => ((a[String(x[k]).replace(/\(.*\)/, "").trim()] = (a[String(x[k]).replace(/\(.*\)/, "").trim()] ?? 0) + 1), a), {});
  console.log(JSON.stringify({ dryRun: dry, projectsWithPending: byProject.size, applied: applied.length, appliedBy: tally(applied, "rule"), leftPending: left.length, leftBy: tally(left, "reason") }, null, 2));
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => pool().end());
