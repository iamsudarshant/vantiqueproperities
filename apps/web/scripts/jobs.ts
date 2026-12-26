/**
 * Background jobs (gap analysis C1 / A2 / O2, 2026-12-16): the email outbox and the daily database backup.
 *
 *   npm run jobs:run              one pass, then exit (Windows Task Scheduler runs this every 5 minutes;
 *                                 see scripts/register-jobs-task.ps1)
 *   npm run jobs:run -- --loop    keep running, one pass every 5 minutes (PM2 app "mmr-jobs" in ecosystem.config.cjs)
 *
 * Each pass:
 *  1. Outbox: creates due reminders for every staff member, retries failed sales-inbox lead emails, and emails each
 *     staff member their unread notifications (lib/outbox.ts).
 *  2. Backup, when the newest file in BACKUP_DAILY_DIR (default <repo>/backups/daily) is older than
 *     BACKUP_EVERY_HOURS (default 24). It runs scripts/backup-db.mjs there, keeping the newest BACKUP_DAILY_KEEP
 *     (default 30). Backups taken by hand in <repo>/backups are never rotated by this job.
 *  3. Off-site copy, when BACKUP_COPY_DIR is set (for example a synced cloud folder or a USB/NAS path): copies the
 *     new backup there and mirrors public/uploads (new or changed files only; nothing is ever deleted there).
 *
 * Every pass writes a row in job_heartbeats, which Admin → Launch checklist shows. Exit code: 0 ok, 1 a step failed.
 */
import { spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { pool } from "../src/lib/db";
import { heartbeat, runOutbox } from "../src/lib/outbox";

const WEB = path.resolve(__dirname, "..");
const REPO = path.resolve(WEB, "..", "..");
const DAILY_DIR = path.resolve(process.env.BACKUP_DAILY_DIR ?? path.join(REPO, "backups", "daily"));
const EVERY_H = Math.max(1, Number(process.env.BACKUP_EVERY_HOURS ?? 24));
const KEEP = Math.max(3, Number(process.env.BACKUP_DAILY_KEEP ?? 30));
const COPY_DIR = process.env.BACKUP_COPY_DIR ? path.resolve(process.env.BACKUP_COPY_DIR) : null;
const LOOP = process.argv.includes("--loop");
const PERIOD_MS = 5 * 60_000;

const ts = () => new Date().toISOString().replace("T", " ").slice(0, 19);
const log = (...a: unknown[]) => console.log(`[jobs ${ts()}]`, ...a);

function newestBackup(dir: string): { file: string; mtime: number } | null {
  if (!existsSync(dir)) return null;
  let best: { file: string; mtime: number } | null = null;
  for (const f of readdirSync(dir)) {
    if (!f.endsWith(".sql.gz")) continue;
    const m = statSync(path.join(dir, f)).mtimeMs;
    if (!best || m > best.mtime) best = { file: path.join(dir, f), mtime: m };
  }
  return best;
}

function runBackupScript(): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(WEB, "scripts", "backup-db.mjs")], {
      cwd: WEB,
      env: { ...process.env, BACKUP_DIR: DAILY_DIR, BACKUP_KEEP: String(KEEP) },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`backup exited ${code}: ${out.trim().slice(-400)}`))));
  });
}

/** Copies files from `src` into `dst` when missing or a different size. Returns how many were copied. */
function mirror(src: string, dst: string): number {
  if (!existsSync(src)) return 0;
  let n = 0;
  for (const entry of readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) n += mirror(s, d);
    else if (entry.isFile()) {
      if (existsSync(d) && statSync(d).size === statSync(s).size) continue;
      mkdirSync(dst, { recursive: true });
      copyFileSync(s, d);
      n++;
    }
  }
  return n;
}

async function backupIfDue(): Promise<void> {
  const before = newestBackup(DAILY_DIR);
  const due = !before || Date.now() - before.mtime >= EVERY_H * 3600_000 - 5 * 60_000;
  let copied: { backups: number; uploads: number } | null = null;
  try {
    if (due) {
      log("backup due; running db:backup →", DAILY_DIR);
      await runBackupScript();
    }
    const latest = newestBackup(DAILY_DIR);
    if (COPY_DIR && (due || !existsSync(path.join(COPY_DIR, "db")))) {
      copied = { backups: mirror(DAILY_DIR, path.join(COPY_DIR, "db")), uploads: mirror(path.join(WEB, "public", "uploads"), path.join(COPY_DIR, "uploads")) };
      log("off-site copy:", copied);
    }
    if (due) {
      const bytes = latest ? statSync(latest.file).size : 0;
      await heartbeat("backup", true, { file: latest ? path.basename(latest.file) : null, bytes, offsite: COPY_DIR ? copied : "not configured" });
      log("backup ok:", latest?.file, `${(bytes / 1048576).toFixed(1)} MB`);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await heartbeat("backup", false, null, msg).catch(() => {});
    throw err;
  }
}

async function pass(): Promise<boolean> {
  let ok = true;
  const outbox = await runOutbox();
  if (outbox) log("outbox:", JSON.stringify(outbox));
  else ok = false;
  try {
    await backupIfDue();
  } catch (err) {
    ok = false;
    console.error(`[jobs ${ts()}] backup failed:`, err instanceof Error ? err.message : err);
  }
  return ok;
}

async function main() {
  if (!LOOP) {
    const ok = await pass();
    await pool().end().catch(() => {});
    process.exit(ok ? 0 : 1);
  }
  log(`looping every ${PERIOD_MS / 60_000} minutes`);
  for (;;) {
    await pass().catch((err) => console.error("[jobs] pass crashed:", err));
    await new Promise((r) => setTimeout(r, PERIOD_MS));
  }
}

main().catch(async (err) => {
  console.error("[jobs] fatal:", err);
  await pool().end().catch(() => {});
  process.exit(1);
});
