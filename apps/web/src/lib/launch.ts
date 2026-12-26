import "server-only";
import { spawn } from "node:child_process";
import { getGoLiveChecklist } from "./content/settings";
import type { ChecklistItem } from "./content/settings-schema";
import { query } from "./db";
import { env, isSmtpConfigured } from "./env";
import { LEAD_EMAIL_MAX_ATTEMPTS } from "./outbox";

/**
 * Launch checklist (gap analysis E1 / S2 / C1 / O2, 2026-12-16): the company and legal settings from the content
 * go-live checklist plus operational checks. Booleans and counts only: no secret leaves this module.
 */

export type LaunchItem = ChecklistItem & { group: "company" | "operations" | "security"; critical: boolean };

type Heartbeat = { job: string; last_run_at: string; last_ok_at: string | null; last_error: string | null; age_min: number; ok_age_min: number | null };

function ffmpegAvailable(): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      const p = spawn(process.env.FFMPEG_PATH || "ffmpeg", ["-version"], { stdio: "ignore", windowsHide: true });
      const t = setTimeout(() => (p.kill(), resolve(false)), 5000);
      p.on("error", () => (clearTimeout(t), resolve(false)));
      p.on("close", (code) => (clearTimeout(t), resolve(code === 0)));
    } catch {
      resolve(false);
    }
  });
}

/** Pure: operational checks from gathered facts (exported for tests). */
export function operationalChecks(f: {
  production: boolean; dbUser: string; trustedProxy: boolean; smtp: boolean; staffCount: number; unsentLeads: number; stuckLeads: number;
  outbox: Heartbeat | null; backup: Heartbeat | null; offsiteCopy: boolean; ffmpeg: boolean;
}): LaunchItem[] {
  const items: LaunchItem[] = [];
  items.push({
    id: "staff", group: "operations", critical: true, label: "At least one agent or editor account exists",
    done: f.staffCount > 0, href: "/admin/users#add-staff-h",
    detail: f.staffCount > 0 ? `${f.staffCount} active agent/editor account(s).` : "Add your sales team in Admin → Users → Add a staff member. They sign in with a temporary MPIN; email is not needed.",
  });
  items.push({
    id: "lead_emails", group: "operations", critical: true, label: "Every enquiry has reached the sales inbox",
    done: f.unsentLeads === 0, href: "/admin/leads",
    detail: f.unsentLeads === 0
      ? "No enquiry is waiting for its email."
      : `${f.unsentLeads} enquiry email(s) not delivered yet${f.stuckLeads ? `, ${f.stuckLeads} of them gave up after ${LEAD_EMAIL_MAX_ATTEMPTS} attempts` : ""}. The leads are safe in Admin → Leads; the outbox keeps retrying once email works.`,
  });
  const outboxFresh = !!f.outbox && f.outbox.age_min <= 20 && !f.outbox.last_error;
  items.push({
    id: "jobs", group: "operations", critical: true, label: "Background jobs are running (email outbox, every 5 minutes)",
    done: outboxFresh,
    detail: !f.outbox
      ? "Never run. On this PC: run scripts\\register-jobs-task.ps1 once. On a server: start the mmr-jobs app in ecosystem.config.cjs (pm2)."
      : f.outbox.last_error
        ? `Last run failed (${f.outbox.last_run_at} UTC): ${f.outbox.last_error}`
        : `Last run ${f.outbox.last_run_at} UTC (${f.outbox.age_min} min ago).`,
  });
  const backupFresh = !!f.backup?.last_ok_at && (f.backup.ok_age_min ?? Infinity) <= 26 * 60;
  items.push({
    id: "backup", group: "operations", critical: true, label: "Daily database backup in the last 26 hours",
    done: backupFresh,
    detail: !f.backup
      ? "No automatic backup yet. The background jobs take one a day (backups/daily)."
      : f.backup.last_error
        ? `Last backup attempt failed (${f.backup.last_run_at} UTC): ${f.backup.last_error}`
        : `Last good backup ${f.backup.last_ok_at} UTC.`,
  });
  items.push({
    id: "offsite", group: "operations", critical: true, label: "Backups and uploaded photos are copied off this computer",
    done: f.offsiteCopy,
    detail: f.offsiteCopy
      ? "BACKUP_COPY_DIR is set: each daily backup and new uploads are copied there."
      : "Set BACKUP_COPY_DIR in apps/web/.env.local to a folder on another disk, a NAS or a synced cloud folder. Until then a disk failure loses the database and every uploaded photo.",
  });
  items.push({
    id: "smtp_ops", group: "operations", critical: true, label: "Outgoing email works (lead emails, staff alerts, sign-in codes)",
    done: f.smtp,
    detail: f.smtp ? "SMTP is configured." : "Set SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS and EMAIL_FROM (e.g. a Gmail App Password). Staff can still sign in with MPIN meanwhile.",
  });
  items.push({
    id: "ffmpeg", group: "operations", critical: false, label: "Video compression tool (ffmpeg) installed",
    done: f.ffmpeg,
    detail: f.ffmpeg ? "ffmpeg found." : "Install ffmpeg on this server or set FFMPEG_PATH; otherwise uploaded videos show “Compression failed”.",
  });
  items.push({
    id: "db_user", group: "security", critical: f.production, label: "The app uses its own database user, not root",
    done: f.dbUser !== "root" && f.dbUser !== "",
    detail: f.dbUser === "root"
      ? "DATABASE_URL signs in as root. Create a user with rights on this database only (see docs/SECURITY.md) and use it in DATABASE_URL."
      : "A dedicated database user is configured.",
  });
  items.push({
    id: "trusted_proxy", group: "security", critical: f.production, label: "TRUSTED_PROXY set (real visitor addresses behind Nginx/Cloudflare)",
    done: f.trustedProxy || !f.production,
    detail: f.trustedProxy ? "Set." : f.production ? "Set TRUSTED_PROXY=loopback (or loopback,cloudflare); otherwise rate limits treat every visitor as the proxy." : "Only needed on the live server.",
  });
  return items;
}

export async function getLaunchChecklist(): Promise<LaunchItem[]> {
  const e = env();
  let dbUser = "";
  try {
    dbUser = decodeURIComponent(new URL(e.DATABASE_URL).username);
  } catch {}
  const [company, [counts], beats, ffmpeg] = await Promise.all([
    getGoLiveChecklist(),
    query<{ staff: number; unsent: number; stuck: number }>(
      `SELECT (SELECT COUNT(*) FROM users WHERE is_active = 1 AND role IN ('agent', 'editor')) staff,
              (SELECT COUNT(*) FROM enquiries WHERE notified_at IS NULL AND deleted_at IS NULL AND status <> 'spam') unsent,
              (SELECT COUNT(*) FROM enquiries WHERE notified_at IS NULL AND deleted_at IS NULL AND status <> 'spam' AND notify_attempts >= ?) stuck`,
      [LEAD_EMAIL_MAX_ATTEMPTS],
    ),
    query<Heartbeat>(
      `SELECT job, DATE_FORMAT(last_run_at, '%Y-%m-%d %H:%i') last_run_at, DATE_FORMAT(last_ok_at, '%Y-%m-%d %H:%i') last_ok_at, last_error,
              TIMESTAMPDIFF(MINUTE, last_run_at, UTC_TIMESTAMP()) age_min, TIMESTAMPDIFF(MINUTE, last_ok_at, UTC_TIMESTAMP()) ok_age_min
         FROM job_heartbeats`,
    ).catch(() => [] as Heartbeat[]),
    ffmpegAvailable(),
  ]);
  const beat = (j: string) => {
    const b = beats.find((x) => x.job === j);
    return b ? { ...b, age_min: Number(b.age_min), ok_age_min: b.ok_age_min == null ? null : Number(b.ok_age_min) } : null;
  };
  const ops = operationalChecks({
    production: e.NODE_ENV === "production", dbUser, trustedProxy: !!process.env.TRUSTED_PROXY?.trim(), smtp: isSmtpConfigured(e),
    staffCount: Number(counts.staff), unsentLeads: Number(counts.unsent), stuckLeads: Number(counts.stuck),
    outbox: beat("outbox"), backup: beat("backup"), offsiteCopy: !!process.env.BACKUP_COPY_DIR?.trim(), ffmpeg,
  });
  return [...company.filter((c) => c.id !== "smtp").map((c) => ({ ...c, group: "company" as const, critical: true })), ...ops];
}
