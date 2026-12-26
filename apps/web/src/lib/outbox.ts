import "server-only";
import { generateNotifications } from "./crm/notifications";
import { execute, query } from "./db";
import { env, isSmtpConfigured } from "./env";
import { displayName } from "./format";
import { sendMail, type MailResult } from "./mail";
import type { Role } from "./auth";

/**
 * Email outbox (gap analysis C1 / A2, 2026-12-16).
 *
 *  1. Sales-inbox emails for enquiries that failed (SMTP down or not yet configured) are retried with backoff until
 *     they go through or LEAD_EMAIL_MAX_ATTEMPTS is reached. Admin → Launch checklist shows any that are still unsent.
 *  2. Time-based reminders (follow-ups due, visits, closing dates, unassigned leads) are generated for every active
 *     staff member, not only when they happen to open the admin.
 *  3. Each staff member with an email address gets one email per run listing their unread notifications from the
 *     last 48 hours. Users can opt out (users.email_alerts = 0). Bodies carry lead numbers and first names only.
 *
 * Runs every 5 minutes inside the Next.js server (instrumentation.ts) and can be run by hand: `npm run outbox:run`.
 */

export const LEAD_EMAIL_MAX_ATTEMPTS = 10;

/** Minutes to wait before retry number `attempts + 1`: 5, 10, 20, 40 … capped at 6 hours. Pure. */
export function leadRetryDelayMinutes(attempts: number): number {
  return Math.min(360, 5 * 2 ** Math.max(0, attempts - 1));
}

type LeadRow = {
  id: number; name: string; phone: string | null; email: string | null; enquiry_type: string; subject: string | null; budget_band: string | null;
  preferred_time: string | null; message: string | null; created_at: string; notify_attempts: number;
  project_name: string | null; project_slug: string | null; rera: string | null;
};

/** The sales-inbox email for one enquiry. Pure (exported for tests). */
export function leadEmail(l: LeadRow, site: string): { subject: string; text: string } {
  const project = l.project_name ? displayName(l.project_name) : null;
  const lines = [
    `New ${l.enquiry_type.replace("_", " ")} enquiry #${l.id}`,
    ...(l.notify_attempts > 0 ? [`(Delivered late: received ${l.created_at} UTC; earlier send attempts failed.)`] : []),
    "",
    ...(l.subject ? [`Subject: ${l.subject}`] : []),
    `Project: ${project ? `${project} (${l.rera ?? "—"})\n${site}/projects/${l.project_slug}` : "General enquiry"}`,
    `Name: ${l.name}`,
    `Phone: ${l.phone ?? "—"}`,
    `Email: ${l.email ?? "—"}`,
    `Budget: ${l.budget_band ?? "—"}`,
    `Best time: ${l.preferred_time || "—"}`,
    `Message: ${l.message || "—"}`,
    "",
    `Consent to contact: yes (given ${l.created_at} UTC)`,
    `Manage: ${site}/admin/leads/${l.id}`,
  ];
  return { subject: `Enquiry #${l.id}: ${project ?? l.subject ?? "General"} — ${l.name}`, text: lines.join("\n") };
}

/**
 * Sends (or re-sends) the sales-inbox email for enquiry `id`. On success sets notified_at; on failure counts the
 * attempt, schedules the next one and writes a `notify_failed` timeline event (first failure only, to keep the
 * timeline readable).
 */
export async function sendLeadEmail(id: number): Promise<MailResult> {
  const [l] = await query<LeadRow>(
    `SELECT e.id, e.name, e.phone, e.email, e.enquiry_type, e.subject, e.budget_band, e.preferred_time, e.message,
            DATE_FORMAT(e.created_at, '%Y-%m-%d %H:%i') created_at, e.notify_attempts,
            p.name project_name, p.slug project_slug,
            (SELECT GROUP_CONCAT(rera_id SEPARATOR ', ') FROM rera_registrations r WHERE r.project_id = p.id) rera
       FROM enquiries e LEFT JOIN projects p ON p.id = e.project_id WHERE e.id = ?`,
    [id],
  );
  if (!l) return { sent: false, reason: "error", detail: "enquiry not found" };
  const e = env();
  const { subject, text } = leadEmail({ ...l, notify_attempts: Number(l.notify_attempts) }, e.NEXT_PUBLIC_SITE_URL.replace(/\/$/, ""));
  const mail = await sendMail(e.ENQUIRY_NOTIFY_TO ?? "vantiqueproperties@gmail.com", subject, text);
  if (mail.sent) {
    await execute("UPDATE enquiries SET notified_at = UTC_TIMESTAMP(), notify_next_at = NULL WHERE id = ?", [id]);
  } else {
    const attempts = Number(l.notify_attempts) + 1;
    await execute("UPDATE enquiries SET notify_attempts = ?, notify_next_at = UTC_TIMESTAMP() + INTERVAL ? MINUTE WHERE id = ?", [
      Math.min(255, attempts), leadRetryDelayMinutes(attempts), id,
    ]);
    if (attempts === 1) {
      await execute("INSERT INTO enquiry_events (enquiry_id, kind, payload_json) VALUES (?, 'notify_failed', ?)", [id, JSON.stringify({ reason: mail.reason })]);
    }
  }
  return mail;
}

/** Retries due lead emails. Returns counts. Skips entirely (without burning attempts) while SMTP is not configured in production. */
export async function retryLeadEmails(): Promise<{ due: number; sent: number; failed: number; skipped?: "smtp_not_configured" }> {
  const due = await query<{ id: number }>(
    `SELECT id FROM enquiries
      WHERE notified_at IS NULL AND deleted_at IS NULL AND status <> 'spam' AND notify_attempts < ?
        AND (notify_next_at IS NULL OR notify_next_at <= UTC_TIMESTAMP())
        AND created_at >= UTC_TIMESTAMP() - INTERVAL 30 DAY
      ORDER BY id LIMIT 50`,
    [LEAD_EMAIL_MAX_ATTEMPTS],
  );
  if (!due.length) return { due: 0, sent: 0, failed: 0 };
  if (!mailCanSend()) return { due: due.length, sent: 0, failed: 0, skipped: "smtp_not_configured" };
  let sent = 0, failed = 0;
  for (const { id } of due) {
    const r = await sendLeadEmail(Number(id));
    if (r.sent) sent++;
    else failed++;
  }
  return { due: due.length, sent, failed };
}

/**
 * True when mail really leaves the building: SMTP is configured, or the explicit console transport is chosen
 * (MAIL_TRANSPORT=console, used by E2E). The plain development console fallback does NOT count: otherwise a dev
 * server without SMTP would mark lead emails and staff alerts as delivered when they were only printed.
 */
function mailCanSend(): boolean {
  return isSmtpConfigured(env()) || process.env.MAIL_TRANSPORT === "console";
}

type DigestRow = { id: number; user_id: number; title: string; link: string | null; email: string; full_name: string | null };

/** The staff alert email for one user. Pure (exported for tests). */
export function staffDigestEmail(rows: Pick<DigestRow, "title" | "link">[], name: string | null, site: string): { subject: string; text: string } {
  const first = (name ?? "").trim().split(/\s+/)[0] || "there";
  const subject = rows.length === 1 ? rows[0].title : `${rows.length} updates: ${rows[0].title} and more`;
  const text = [
    `Hello ${first},`,
    "",
    ...rows.map((r) => `• ${r.title}${r.link ? `\n  ${site}${r.link}` : ""}`),
    "",
    `All notifications: ${site}/admin/notifications`,
    "You get these emails because you have a staff account. To stop them, ask an admin to turn off email alerts for your account.",
  ].join("\n");
  return { subject: subject.slice(0, 180), text };
}

/** Emails each staff member their unread, un-emailed notifications from the last 48 hours (one email per person). */
export async function emailStaffNotifications(): Promise<{ users: number; sent: number; failed: number; skipped?: "smtp_not_configured" }> {
  const rows = await query<DigestRow>(
    `SELECT n.id, n.user_id, n.title, n.link, u.email, u.full_name
       FROM notifications n JOIN users u ON u.id = n.user_id
      WHERE n.emailed_at IS NULL AND n.read_at IS NULL AND n.email_attempts < 5
        AND n.created_at >= UTC_TIMESTAMP() - INTERVAL 48 HOUR
        AND u.is_active = 1 AND u.email IS NOT NULL AND u.email_alerts = 1 AND u.role IN ('agent', 'editor', 'admin')
      ORDER BY n.user_id, n.id LIMIT 1000`,
  );
  if (!rows.length) return { users: 0, sent: 0, failed: 0 };
  if (!mailCanSend()) return { users: 0, sent: 0, failed: 0, skipped: "smtp_not_configured" };
  const byUser = new Map<number, DigestRow[]>();
  for (const r of rows) {
    const k = Number(r.user_id);
    byUser.set(k, [...(byUser.get(k) ?? []), r]);
  }
  const site = env().NEXT_PUBLIC_SITE_URL.replace(/\/$/, "");
  let sent = 0, failed = 0;
  for (const list of byUser.values()) {
    const items = list.slice(0, 25);
    const { subject, text } = staffDigestEmail(items, list[0].full_name, site);
    const mail = await sendMail(list[0].email, subject, text);
    const ids = list.map((r) => Number(r.id));
    const marks = ids.map(() => "?").join(",");
    if (mail.sent) {
      sent++;
      await execute(`UPDATE notifications SET emailed_at = UTC_TIMESTAMP() WHERE id IN (${marks})`, ids);
    } else {
      failed++;
      await execute(`UPDATE notifications SET email_attempts = email_attempts + 1 WHERE id IN (${marks})`, ids);
    }
  }
  return { users: byUser.size, sent, failed };
}

/** Creates due reminders for every active staff member (each is throttled to once per 5 minutes). */
export async function generateAllReminders(): Promise<number> {
  const staff = await query<{ id: number; role: Role }>("SELECT id, role FROM users WHERE is_active = 1 AND role IN ('agent', 'editor', 'admin')");
  let n = 0;
  for (const s of staff) n += await generateNotifications({ id: Number(s.id), role: s.role });
  return n;
}

export async function heartbeat(job: string, ok: boolean, detail: unknown, error?: string): Promise<void> {
  await execute(
    `INSERT INTO job_heartbeats (job, last_run_at, last_ok_at, last_error, detail_json) VALUES (?, UTC_TIMESTAMP(), IF(?, UTC_TIMESTAMP(), NULL), ?, ?)
     ON DUPLICATE KEY UPDATE last_run_at = VALUES(last_run_at), last_ok_at = IF(?, UTC_TIMESTAMP(), last_ok_at),
                             last_error = VALUES(last_error), detail_json = VALUES(detail_json)`,
    [job, ok ? 1 : 0, error?.slice(0, 500) ?? null, JSON.stringify(detail ?? null), ok ? 1 : 0],
  );
}

declare global {
  var __vpappOutboxRunning: boolean | undefined;
}

/** One outbox pass: reminders, lead email retries, staff alert emails. Never throws; overlapping runs are skipped. */
export async function runOutbox(): Promise<Record<string, unknown> | null> {
  if (globalThis.__vpappOutboxRunning) return null;
  globalThis.__vpappOutboxRunning = true;
  try {
    const reminders = await generateAllReminders();
    const leads = await retryLeadEmails();
    const staff = await emailStaffNotifications();
    const detail = { reminders, leads, staff };
    await heartbeat("outbox", true, detail).catch(() => {});
    return detail;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[outbox] run failed:", msg);
    await heartbeat("outbox", false, null, msg).catch(() => {});
    return null;
  } finally {
    globalThis.__vpappOutboxRunning = false;
  }
}
