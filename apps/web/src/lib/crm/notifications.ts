import "server-only";
import { execute, query } from "../db";
import type { CrmActor } from "./scope";

/**
 * In-app notifications (spec §12; owner decision 8: in-app only until SMTP is configured).
 *
 * Event notifications (assignment, negotiation update) are written when the event happens. Time-based ones
 * (follow-ups due / overdue, upcoming site visits, closing deadlines, new unassigned leads for admins) are generated
 * lazily for the signed-in user when the admin layout loads, at most once per 5 minutes per user. Every row has a
 * dedupe_key and is inserted with INSERT IGNORE, so a reminder is created once however often generation runs.
 *
 * Privacy: titles and bodies carry the lead number and buyer first name at most; never a phone number or email.
 * A user only receives notifications about leads they can see.
 */

export type NotificationInput = {
  kind: string; title: string; body?: string | null; link?: string | null; entityType?: string | null; entityId?: string | number | null; dedupeKey: string;
};

/** Inserts one notification unless (user, dedupeKey) already exists. Returns true when a row was created. */
export async function notify(userId: number, n: NotificationInput): Promise<boolean> {
  const res = await execute(
    `INSERT IGNORE INTO notifications (user_id, kind, title, body, link, entity_type, entity_id, dedupe_key)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [userId, n.kind.slice(0, 40), n.title.slice(0, 200), n.body?.slice(0, 500) ?? null, n.link?.slice(0, 300) ?? null, n.entityType ?? null,
      n.entityId == null ? null : String(n.entityId), n.dedupeKey.slice(0, 150)],
  );
  return res.affectedRows === 1;
}

/** "Lead #12 assigned to you" for the new assignee (one per assignment event). */
export async function notifyAssignment(userId: number, leadId: number, eventId: number): Promise<boolean> {
  return notify(userId, {
    kind: "lead.assigned", title: `Lead #${leadId} was assigned to you`, link: `/admin/leads/${leadId}`,
    entityType: "enquiry", entityId: leadId, dedupeKey: `lead.assigned:${eventId}`,
  });
}

const firstName = (name: string | null | undefined) => (name ?? "").trim().split(/\s+/)[0]?.slice(0, 40) || "buyer";

const THROTTLE_MS = 5 * 60_000;
declare global {
  var __vpappNotifyRuns: Map<number, number> | undefined;
}
const lastRun = () => (globalThis.__vpappNotifyRuns ??= new Map<number, number>());

/** Clears the per-user throttle (tests). */
export function resetNotificationThrottle() {
  lastRun().clear();
}

/**
 * Generates due reminders for `user` (throttled to once per 5 minutes per user unless `force`). Returns how many
 * notifications were created. Only the user's own follow-ups, visits and leads are considered.
 */
export async function generateNotifications(user: CrmActor, opts: { force?: boolean; now?: number } = {}): Promise<number> {
  const now = opts.now ?? Date.now();
  const prev = lastRun().get(user.id);
  if (!opts.force && prev != null && now - prev < THROTTLE_MS) return 0;
  lastRun().set(user.id, now);
  let created = 0;

  // Follow-ups assigned to the user: overdue, and due in the next 24 hours.
  const fus = await query<{ id: number; enquiry_id: number; due_at: string; overdue: number; name: string }>(
    `SELECT f.id, f.enquiry_id, f.due_at, f.due_at < UTC_TIMESTAMP() overdue, e.name
       FROM lead_follow_ups f JOIN enquiries e ON e.id = f.enquiry_id
      WHERE f.status = 'pending' AND f.assigned_to = ? AND e.deleted_at IS NULL
        AND f.due_at < UTC_TIMESTAMP() + INTERVAL 24 HOUR
      ORDER BY f.due_at LIMIT 200`,
    [user.id],
  );
  for (const f of fus) {
    const overdue = Number(f.overdue) === 1;
    if (await notify(user.id, {
      kind: overdue ? "follow_up.overdue" : "follow_up.due",
      title: overdue ? `Overdue follow-up: lead #${f.enquiry_id} (${firstName(f.name)})` : `Follow-up due: lead #${f.enquiry_id} (${firstName(f.name)})`,
      link: `/admin/leads/${f.enquiry_id}#follow-ups`, entityType: "follow_up", entityId: f.id,
      dedupeKey: `${overdue ? "fu.overdue" : "fu.due"}:${f.id}:${f.due_at}`,
    })) created++;
  }

  // Site visits assigned to the user in the next 48 hours.
  const visits = await query<{ id: number; enquiry_id: number; visit_at: string; name: string }>(
    `SELECT v.id, v.enquiry_id, v.visit_at, e.name FROM site_visits v JOIN enquiries e ON e.id = v.enquiry_id
      WHERE v.status = 'scheduled' AND v.assigned_to = ? AND e.deleted_at IS NULL
        AND v.visit_at >= UTC_TIMESTAMP() AND v.visit_at < UTC_TIMESTAMP() + INTERVAL 48 HOUR
      ORDER BY v.visit_at LIMIT 100`,
    [user.id],
  );
  for (const v of visits) {
    if (await notify(user.id, {
      kind: "visit.upcoming", title: `Upcoming site visit: lead #${v.enquiry_id} (${firstName(v.name)})`,
      link: `/admin/leads/${v.enquiry_id}#visits`, entityType: "site_visit", entityId: v.id, dedupeKey: `visit.upcoming:${v.id}:${v.visit_at}`,
    })) created++;
  }

  // Closing deadlines within 7 days on the user's open leads.
  const closings = await query<{ id: number; enquiry_id: number; expected_closing_date: string }>(
    `SELECT c.id, c.enquiry_id, c.expected_closing_date FROM lead_closings c JOIN enquiries e ON e.id = c.enquiry_id
      WHERE e.assigned_to = ? AND e.deleted_at IS NULL AND e.stage NOT IN ('won','lost') AND c.actual_closing_date IS NULL
        AND c.expected_closing_date IS NOT NULL AND c.expected_closing_date <= UTC_DATE() + INTERVAL 7 DAY
      LIMIT 100`,
    [user.id],
  );
  for (const c of closings) {
    if (await notify(user.id, {
      kind: "closing.deadline", title: `Closing date ${c.expected_closing_date} for lead #${c.enquiry_id}`,
      link: `/admin/leads/${c.enquiry_id}#closing`, entityType: "enquiry", entityId: c.enquiry_id, dedupeKey: `closing.deadline:${c.id}:${c.expected_closing_date}`,
    })) created++;
  }

  // Admins: new leads (last 7 days) that nobody has been assigned to yet (no auto-assignment, owner decision 6).
  if (user.role === "admin") {
    const fresh = await query<{ id: number }>(
      `SELECT id FROM enquiries WHERE assigned_to IS NULL AND deleted_at IS NULL AND stage = 'new_lead' AND status <> 'spam'
          AND created_at >= UTC_TIMESTAMP() - INTERVAL 7 DAY ORDER BY id DESC LIMIT 50`,
    );
    for (const l of fresh) {
      if (await notify(user.id, {
        kind: "lead.new", title: `New lead #${l.id} is waiting to be assigned`, link: `/admin/leads/${l.id}`,
        entityType: "enquiry", entityId: l.id, dedupeKey: `lead.new:${l.id}`,
      })) created++;
    }
  }
  return created;
}

export async function unreadCount(userId: number): Promise<number> {
  const [r] = await query<{ n: number }>("SELECT COUNT(*) n FROM notifications WHERE user_id = ? AND read_at IS NULL", [userId]);
  return Number(r?.n ?? 0);
}

export type NotificationRow = { id: number; kind: string; title: string; body: string | null; link: string | null; read_at: string | null; created_at: string };

export async function listNotifications(userId: number, opts: { unreadOnly: boolean; limit: number; offset: number }) {
  const where = `user_id = ?${opts.unreadOnly ? " AND read_at IS NULL" : ""}`;
  const [{ n }] = await query<{ n: number }>(`SELECT COUNT(*) n FROM notifications WHERE ${where}`, [userId]);
  const rows = await query<NotificationRow>(
    `SELECT id, kind, title, body, link, read_at, created_at FROM notifications WHERE ${where} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`,
    [userId, opts.limit, opts.offset],
  );
  return { rows: rows.map((r) => ({ ...r, id: Number(r.id) })), total: Number(n) };
}

/** Marks the user's notifications read (all, or the given ids). Never touches another user's rows. */
export async function markRead(userId: number, ids?: number[]): Promise<number> {
  if (ids && ids.length === 0) return 0;
  const clean = ids?.filter((i) => Number.isSafeInteger(i) && i > 0).slice(0, 500);
  if (clean && clean.length === 0) return 0;
  const res = clean
    ? await execute(`UPDATE notifications SET read_at = UTC_TIMESTAMP() WHERE user_id = ? AND read_at IS NULL AND id IN (${clean.map(() => "?").join(",")})`, [userId, ...clean])
    : await execute("UPDATE notifications SET read_at = UTC_TIMESTAMP() WHERE user_id = ? AND read_at IS NULL", [userId]);
  return res.affectedRows;
}

/** For the admin layout: generate reminders (throttled) and return the unread count. Never throws (0 on any error). */
export async function navUnreadCount(user: CrmActor): Promise<number> {
  try {
    await generateNotifications(user);
    return await unreadCount(user.id);
  } catch (e) {
    // e.g. migration 032 not applied yet: the admin area must keep working.
    console.error("[crm] notifications unavailable:", e instanceof Error ? e.message : e);
    return 0;
  }
}
