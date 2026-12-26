/**
 * Security-event retention (owner decision 11): removes security_events rows older than the retention period
 * (security_settings.events_retention_days, default 90). DRY-RUN BY DEFAULT: it only counts what it would remove.
 *
 *   npx tsx --conditions=react-server --env-file=.env.local scripts/security-cleanup.ts            (dry run)
 *   npx tsx --conditions=react-server --env-file=.env.local scripts/security-cleanup.ts --apply    (delete)
 *   ... --days=120                 (override the retention; never below 30)
 *
 * Scope is deliberately narrow:
 *  - only `security_events` (operational log, not business data);
 *  - never ip_blocks (block history is the audit trail of who blocked whom), never audit_log;
 *  - never sessions or auth_otps: purging those needs the owner's approval under the never-delete rule, which has
 *    not been given (2026-11-23).
 * Deletes in batches of 5,000 rows so the table is never locked for long. Run `npm run db:backup` first if the
 * events are needed for an investigation. Each --apply run writes one audit_log row (security.events_cleanup).
 *
 * Exit code: 0 done, 1 error.
 */
import { execute, pool, query } from "../src/lib/db";

const arg = (name: string) => process.argv.find((x) => x.startsWith(`--${name}=`))?.slice(name.length + 3);
const APPLY = process.argv.includes("--apply");
const MIN_DAYS = 30;
const BATCH = 5000;

async function retentionDays(): Promise<number> {
  const override = arg("days");
  if (override !== undefined) {
    const n = Number(override);
    if (!Number.isInteger(n) || n < MIN_DAYS || n > 3650) throw new Error(`--days must be a whole number from ${MIN_DAYS} to 3650`);
    return n;
  }
  try {
    const [r] = await query<{ v: string }>("SELECT v FROM security_settings WHERE k = 'events_retention_days'");
    const n = Number(r?.v);
    if (Number.isInteger(n) && n >= MIN_DAYS && n <= 3650) return n;
  } catch {
    // table missing: default
  }
  return 90;
}

async function main() {
  const days = await retentionDays();
  const [c] = await query<{ n: number; oldest: string | null }>(
    "SELECT COUNT(*) n, MIN(created_at) oldest FROM security_events WHERE created_at < UTC_TIMESTAMP() - INTERVAL ? DAY",
    [days],
  );
  const due = Number(c?.n ?? 0);
  console.log(`security_events older than ${days} days: ${due.toLocaleString("en-IN")} row(s)${c?.oldest ? ` (oldest ${c.oldest} UTC)` : ""}`);
  console.log("sessions / auth_otps: not touched (purge not approved by the owner).");
  // Block history is kept (audit trail, never-delete rule); report its size so the owner can decide on archiving.
  try {
    const [b] = await query<{ total: number; inactive: number }>(
      "SELECT COUNT(*) total, SUM(revoked_at IS NOT NULL OR (expires_at IS NOT NULL AND expires_at <= UTC_TIMESTAMP())) inactive FROM ip_blocks",
    );
    const [i] = await query<{ total: number; old: number }>(
      "SELECT COUNT(*) total, SUM(blocked_at < UTC_TIMESTAMP() - INTERVAL ? DAY) old FROM security_block_incidents",
      [days],
    );
    console.log(
      `ip_blocks: ${Number(b?.total ?? 0).toLocaleString("en-IN")} row(s), ${Number(b?.inactive ?? 0).toLocaleString("en-IN")} expired or revoked; ` +
        `security_block_incidents: ${Number(i?.total ?? 0).toLocaleString("en-IN")} row(s), ${Number(i?.old ?? 0).toLocaleString("en-IN")} older than ${days} days. ` +
        "Kept (archiving needs the owner's approval).",
    );
  } catch {
    // tables missing before migrations 033/036
  }
  if (!APPLY) {
    console.log("Dry run: nothing deleted. Re-run with --apply to delete.");
    return;
  }
  let removed = 0;
  for (;;) {
    const res = await execute("DELETE FROM security_events WHERE created_at < UTC_TIMESTAMP() - INTERVAL ? DAY ORDER BY id LIMIT ?", [days, BATCH]);
    removed += res.affectedRows;
    if (res.affectedRows < BATCH) break;
  }
  await execute("INSERT INTO audit_log (actor_id, action, entity_type, entity_id, diff_json) VALUES (NULL, 'security.events_cleanup', 'security_events', 'retention', ?)", [
    JSON.stringify({ retention_days: days, removed }),
  ]).catch(() => {});
  console.log(`Deleted ${removed.toLocaleString("en-IN")} row(s).`);
}

main()
  .then(() => pool().end())
  .catch(async (e) => {
    console.error(e instanceof Error ? e.message : e);
    await pool().end().catch(() => {});
    process.exit(1);
  });
