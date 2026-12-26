import "server-only";
import type { RowDataPacket } from "@/lib/pg-compat";
import { writeAudit } from "../audit";
import { query } from "../db";
import { ENQUIRY_TYPES } from "../enquiry-schema";
import { notifyAssignment } from "./notifications";
import { findOrCreateBuyer, resolveProject } from "./buyers";
import { ACTIVE_STAGES, checkTransition, isStage, LEAD_SOURCES, PRIORITIES, STAGE_LABEL, STAGES, type Stage } from "./pipeline";
import {
  addLeadEvent, assertAssignable, canManageCrm, CrmError, isAdmin, leadScope, lockLead, withTx, writeStageChange, type CrmActor,
} from "./scope";

/**
 * Leads (spec §5.2, §6). A lead is a row in `enquiries`; its activity timeline is `enquiry_events`.
 * Every function takes the signed-in actor and applies leadScope/lockLead, so an agent can never read or change a
 * lead that is not assigned to them (they get "Lead not found.").
 */

/* ---------- Stage moves (Kanban, Move-to select, lead page) ---------- */

export type MoveResult = { ok: true; stage: Stage } | { ok: false; error: string; current?: Stage };

/**
 * Moves a lead to `to`. `expectedFrom` is the stage the user saw: if someone else moved the lead meanwhile the move
 * is rejected (no lost update) and the current stage is returned so the board can restore the card.
 */
export async function moveLeadStage(
  actor: CrmActor,
  id: number,
  expectedFrom: string,
  to: string,
  opts: { reason?: string | null; onHoldUntil?: string | null } = {},
): Promise<MoveResult> {
  if (!isStage(to) || !isStage(expectedFrom)) return { ok: false, error: "Unknown stage." };
  if (opts.onHoldUntil && !/^\d{4}-\d{2}-\d{2}$/.test(opts.onHoldUntil)) return { ok: false, error: "Invalid on-hold date." };
  try {
    return await withTx(async (conn) => {
      const lead = await lockLead(conn, actor, id);
      if (lead.stage !== expectedFrom) {
        return { ok: false as const, error: `This lead was moved to another stage by someone else. It is now in “${STAGE_LABEL[lead.stage]}”.`, current: lead.stage };
      }
      const check = checkTransition(lead.stage, to, actor.role);
      if (!check.ok) return { ok: false as const, error: check.reason, current: lead.stage };
      await writeStageChange(conn, actor.id, lead, to, opts);
      return { ok: true as const, stage: to };
    });
  } catch (e) {
    if (e instanceof CrmError) return { ok: false, error: e.message };
    console.error("[crm] moveLeadStage", e);
    return { ok: false, error: "The move could not be saved. Please try again." };
  }
}

/** Marks a lead as spam (status-only flag): stage Lost, status spam. Editors and admins. */
export async function markSpam(actor: CrmActor, id: number): Promise<void> {
  if (!canManageCrm(actor)) throw new CrmError("forbidden", "Only editors and admins can mark spam.");
  await withTx(async (conn) => {
    const lead = await lockLead(conn, actor, id);
    if (lead.status === "spam") return;
    if (lead.stage === "won" && !isAdmin(actor)) throw new CrmError("transition", "Only an administrator can change a won lead.");
    await writeStageChange(conn, actor.id, lead, "lost", { reason: "spam", spam: true });
  });
}

/* ---------- Assignment, priority, notes ---------- */

/**
 * Updates assignment (editors/admins only), priority and/or adds a note. Unchanged values are no-ops.
 * Returns what changed, for the confirmation message.
 */
export async function updateLeadMeta(
  actor: CrmActor,
  id: number,
  patch: { assignedTo?: number | null; priority?: string; note?: string },
): Promise<string[]> {
  if (patch.priority !== undefined && !(PRIORITIES as readonly string[]).includes(patch.priority)) throw new CrmError("invalid", "Invalid priority.");
  let assignedEvent: { eventId: number; to: number } | null = null;
  const changed = await withTx(async (conn) => {
    const lead = await lockLead(conn, actor, id);
    const out: string[] = [];
    if (patch.assignedTo !== undefined && canManageCrm(actor) && patch.assignedTo !== lead.assignedTo) {
      if (patch.assignedTo != null) await assertAssignable(conn, patch.assignedTo);
      await conn.query("UPDATE enquiries SET assigned_to = ? WHERE id = ?", [patch.assignedTo, id]);
      // Pending follow-ups and upcoming visits move with the lead.
      await conn.query("UPDATE lead_follow_ups SET assigned_to = ? WHERE enquiry_id = ? AND status = 'pending'", [patch.assignedTo, id]);
      await conn.query("UPDATE site_visits SET assigned_to = ? WHERE enquiry_id = ? AND status = 'scheduled'", [patch.assignedTo, id]);
      const eventId = await addLeadEvent(conn, id, actor.id, "assigned", { to: patch.assignedTo });
      await writeAudit(conn, actor.id, "crm.lead.assign", "enquiry", id, { before: { assignedTo: lead.assignedTo }, after: { assignedTo: patch.assignedTo } });
      if (patch.assignedTo != null && patch.assignedTo !== actor.id) assignedEvent = { eventId, to: patch.assignedTo };
      out.push(patch.assignedTo == null ? "unassigned" : "assigned");
    }
    if (patch.priority !== undefined) {
      const [[cur]] = await conn.query<RowDataPacket[]>("SELECT priority FROM enquiries WHERE id = ?", [id]);
      if (cur.priority !== patch.priority) {
        await conn.query("UPDATE enquiries SET priority = ? WHERE id = ?", [patch.priority, id]);
        await addLeadEvent(conn, id, actor.id, "priority", { from: cur.priority, to: patch.priority });
        await writeAudit(conn, actor.id, "crm.lead.priority", "enquiry", id, { before: { priority: cur.priority }, after: { priority: patch.priority } });
        out.push("priority");
      }
    }
    const note = patch.note?.trim();
    if (note) {
      await addLeadEvent(conn, id, actor.id, "note", { text: note.slice(0, 2000) });
      out.push("note");
    }
    return out;
  });
  if (assignedEvent) {
    const a = assignedEvent as { eventId: number; to: number };
    await notifyAssignment(a.to, id, a.eventId).catch((e) => console.error("[crm] notifyAssignment", e));
  }
  return changed;
}

/* ---------- Contact log ---------- */

export async function logContact(
  actor: CrmActor,
  id: number,
  c: { contactedAt: string; method: string; outcome: string; notes: string | null },
): Promise<{ advanced: boolean }> {
  return withTx(async (conn) => {
    const lead = await lockLead(conn, actor, id);
    await conn.query("INSERT INTO lead_contacts (enquiry_id, actor_id, contacted_at, method, outcome, notes) VALUES (?, ?, ?, ?, ?, ?)", [
      id, actor.id, c.contactedAt, c.method, c.outcome, c.notes,
    ]);
    await conn.query("UPDATE enquiries SET last_contact_at = GREATEST(COALESCE(last_contact_at, ?), ?) WHERE id = ?", [c.contactedAt, c.contactedAt, id]);
    await addLeadEvent(conn, id, actor.id, "contact", { method: c.method, outcome: c.outcome, at: c.contactedAt, ...(c.notes ? { text: c.notes.slice(0, 2000) } : {}) });
    await writeAudit(conn, actor.id, "crm.lead.contact", "enquiry", id, { after: { method: c.method, outcome: c.outcome } });
    // A first contact moves a new lead to Contacted.
    if (lead.stage === "new_lead") {
      await writeStageChange(conn, actor.id, lead, "contacted", { reason: "Contact logged" });
      return { advanced: true };
    }
    return { advanced: false };
  });
}

/**
 * Moves an active lead forward to `to` when it is in an earlier active stage (used when a site visit is scheduled
 * or an offer is recorded). Never moves backwards and never touches won/lost/on-hold leads.
 */
export async function advanceIfEarlier(conn: Parameters<typeof lockLead>[0], actorId: number, lead: Awaited<ReturnType<typeof lockLead>>, to: Stage, reason: string) {
  const a = ACTIVE_STAGES.indexOf(lead.stage as (typeof ACTIVE_STAGES)[number]);
  const b = ACTIVE_STAGES.indexOf(to as (typeof ACTIVE_STAGES)[number]);
  if (a >= 0 && b > a) {
    await writeStageChange(conn, actorId, lead, to, { reason });
    return true;
  }
  return false;
}

/* ---------- Create / archive ---------- */

/** Creates a lead by hand (walk-in, phone call, referral…) for a new or existing buyer. Editors and admins. */
export async function createLead(
  actor: CrmActor,
  input: {
    buyerId?: number | null;
    buyer?: { name: string; phone: string | null; email: string | null };
    projectRef?: string | null;
    enquiryType: string;
    source: string;
    priority: string;
    message: string | null;
    budgetBand: string | null;
    assignedTo: number | null;
  },
): Promise<number> {
  // Agents may record a WALK-IN lead for themselves (offline app, owner decision 2026-12-16); everything else needs
  // an editor or admin.
  const agentWalkIn = actor.role === "agent" && input.source === "walk_in" && input.assignedTo === actor.id && !input.buyerId;
  if (!canManageCrm(actor) && !agentWalkIn) throw new CrmError("forbidden", "Only editors and admins can add leads.");
  if (!(ENQUIRY_TYPES as readonly string[]).includes(input.enquiryType)) throw new CrmError("invalid", "Invalid enquiry type.");
  if (!(LEAD_SOURCES as readonly string[]).includes(input.source)) throw new CrmError("invalid", "Invalid lead source.");
  if (!(PRIORITIES as readonly string[]).includes(input.priority)) throw new CrmError("invalid", "Invalid priority.");
  const project = input.projectRef ? await resolveProject(input.projectRef) : null;
  if (input.projectRef && !project) throw new CrmError("invalid", "No project matches that slug, link or MahaRERA number.");
  let notify: { to: number; eventId: number } | null = null;
  const id = await withTx(async (conn) => {
    let buyer: { id: number; full_name: string; phone: string | null; email: string | null };
    if (input.buyerId) {
      const [[b]] = await conn.query<RowDataPacket[]>("SELECT id, full_name, phone, email FROM buyers WHERE id = ? AND deleted_at IS NULL FOR UPDATE", [input.buyerId]);
      if (!b) throw new CrmError("not_found", "Buyer not found.");
      buyer = { id: Number(b.id), full_name: b.full_name, phone: b.phone, email: b.email };
    } else if (input.buyer) {
      const r = await findOrCreateBuyer(conn, { name: input.buyer.name, phone: input.buyer.phone, email: input.buyer.email, source: input.source, createdBy: actor.id, budgetBand: input.budgetBand });
      const [[b]] = await conn.query<RowDataPacket[]>("SELECT id, full_name, phone, email FROM buyers WHERE id = ?", [r.id]);
      buyer = { id: Number(b.id), full_name: b.full_name, phone: b.phone, email: b.email };
    } else throw new CrmError("invalid", "Choose a buyer.");
    if (input.assignedTo != null) await assertAssignable(conn, input.assignedTo);
    // Consent: staff record leads only for people who asked to be contacted (walk-in, call, referral).
    const [res] = await conn.query(
      `INSERT INTO enquiries (project_id, buyer_id, name, phone, email, enquiry_type, budget_band, message, consent, status, stage, stage_changed_at,
                              priority, lead_source, assigned_to, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 'new', 'new_lead', UTC_TIMESTAMP(), ?, ?, ?, ?)`,
      [project?.id ?? null, buyer.id, buyer.full_name, buyer.phone, buyer.email, input.enquiryType, input.budgetBand, input.message,
        input.priority, input.source, input.assignedTo, actor.id],
    );
    const leadId = Number((res as { insertId: number }).insertId);
    await conn.query("INSERT INTO lead_stage_history (enquiry_id, from_stage, to_stage, actor_id, reason) VALUES (?, NULL, 'new_lead', ?, 'Created by staff')", [leadId, actor.id]);
    await addLeadEvent(conn, leadId, actor.id, "created", { type: input.enquiryType, source: input.source, by: "staff" });
    if (project) await conn.query("INSERT IGNORE INTO buyer_projects (buyer_id, project_id, relation, created_by) VALUES (?, ?, 'interested', ?)", [buyer.id, project.id, actor.id]);
    if (input.assignedTo != null) {
      const eventId = await addLeadEvent(conn, leadId, actor.id, "assigned", { to: input.assignedTo });
      if (input.assignedTo !== actor.id) notify = { to: input.assignedTo, eventId };
    }
    await writeAudit(conn, actor.id, "crm.lead.create", "enquiry", leadId, {
      after: { buyerId: buyer.id, projectId: project?.id ?? null, source: input.source, priority: input.priority, assignedTo: input.assignedTo },
    });
    return leadId;
  });
  if (notify) {
    const n = notify as { to: number; eventId: number };
    await notifyAssignment(n.to, id, n.eventId).catch((e) => console.error("[crm] notifyAssignment", e));
  }
  return id;
}

/** Archives (soft-deletes) a lead. Admins only; history is kept. */
export async function archiveLead(actor: CrmActor, id: number, reason: string | null): Promise<void> {
  if (!isAdmin(actor)) throw new CrmError("forbidden", "Only an administrator can archive a lead.");
  await withTx(async (conn) => {
    await lockLead(conn, actor, id);
    await conn.query("UPDATE enquiries SET deleted_at = UTC_TIMESTAMP() WHERE id = ?", [id]);
    await addLeadEvent(conn, id, actor.id, "archived", reason ? { reason: reason.slice(0, 300) } : {});
    await writeAudit(conn, actor.id, "crm.lead.archive", "enquiry", id, { after: { archived: true, reason } });
  });
}

/* ---------- Reads ---------- */

export type LeadRow = {
  id: number; name: string; phone: string | null; email: string | null; stage: Stage; status: string; priority: string; lead_source: string;
  enquiry_type: string; budget_band: string | null; created_at: string; stage_changed_at: string | null; last_contact_at: string | null;
  next_follow_up_at: string | null; assigned_to: number | null; assignee: string | null; project_name: string | null; project_slug: string | null;
  project_id: number | null; buyer_id: number | null; subject: string | null;
};

const LEAD_COLS = `e.id, e.name, e.phone, e.email, e.stage, e.status, e.priority, e.lead_source, e.enquiry_type, e.budget_band, e.created_at,
  e.stage_changed_at, e.last_contact_at, e.next_follow_up_at, e.assigned_to, e.buyer_id, e.subject, e.project_id,
  COALESCE(u.full_name, u.email, u.phone) assignee, p.name project_name, p.slug project_slug`;
const LEAD_FROM = "enquiries e LEFT JOIN users u ON u.id = e.assigned_to LEFT JOIN projects p ON p.id = e.project_id";

/** Lead list segments (spec §5.2). */
export const LEAD_SEGMENTS = {
  all: { label: "All", sql: "1=1" },
  new: { label: "New", sql: "e.stage = 'new_lead'" },
  contacted: { label: "Contacted", sql: "e.stage = 'contacted'" },
  active: { label: "Active", sql: "e.stage IN ('contacted','follow_up','site_visit','negotiation','closing')" },
  follow_up: { label: "Follow-up", sql: "e.stage = 'follow_up'" },
  site_visit: { label: "Site visit", sql: "e.stage = 'site_visit'" },
  negotiation: { label: "Negotiation", sql: "e.stage = 'negotiation'" },
  closing: { label: "Closing", sql: "e.stage = 'closing'" },
  won: { label: "Converted", sql: "e.stage = 'won'" },
  lost: { label: "Lost", sql: "e.stage = 'lost'" },
  on_hold: { label: "On hold", sql: "e.stage = 'on_hold'" },
} as const;
export type LeadSegment = keyof typeof LEAD_SEGMENTS;

export const LEAD_SORTS = {
  received: "e.created_at",
  stage_changed: "e.stage_changed_at",
  next_follow_up: "e.next_follow_up_at",
  last_contact: "e.last_contact_at",
  priority: "FIELD(e.priority, 'low','normal','high','urgent')",
  name: "e.name",
} as const;

/** Segment counts in the actor's scope. */
export async function leadSegmentCounts(actor: CrmActor): Promise<Record<LeadSegment, number>> {
  const s = leadScope(actor);
  const [r] = await query<Record<string, number>>(
    `SELECT ${Object.entries(LEAD_SEGMENTS).map(([k, v]) => `SUM(${v.sql}) \`${k}\``).join(", ")} FROM enquiries e WHERE ${s.sql}`,
    s.params,
  );
  return Object.fromEntries(Object.keys(LEAD_SEGMENTS).map((k) => [k, Number(r?.[k] ?? 0)])) as Record<LeadSegment, number>;
}

/** Paged lead list. `where` holds extra, already-parameterised filters on alias e/p. */
export async function listLeads(
  actor: CrmActor,
  opts: { segment: LeadSegment; where: { sql: string; params: unknown[] }; sort: keyof typeof LEAD_SORTS; dir: "asc" | "desc"; limit: number; offset: number },
): Promise<{ rows: LeadRow[]; total: number }> {
  const s = leadScope(actor);
  const where = `${s.sql} AND ${LEAD_SEGMENTS[opts.segment].sql} AND ${opts.where.sql}`;
  const params = [...s.params, ...opts.where.params];
  const [{ n }] = await query<{ n: number }>(`SELECT COUNT(*) n FROM ${LEAD_FROM} WHERE ${where}`, params);
  const col = LEAD_SORTS[opts.sort];
  const rows = await query<LeadRow>(
    `SELECT ${LEAD_COLS} FROM ${LEAD_FROM} WHERE ${where}
      ORDER BY ${col} IS NULL, ${col} ${opts.dir === "asc" ? "ASC" : "DESC"}, e.id DESC LIMIT ? OFFSET ?`,
    [...params, opts.limit, opts.offset],
  );
  return { rows: rows.map(normaliseLead), total: Number(n) };
}

function normaliseLead<T extends LeadRow>(r: T): T {
  return {
    ...r, id: Number(r.id), assigned_to: r.assigned_to == null ? null : Number(r.assigned_to), buyer_id: r.buyer_id == null ? null : Number(r.buyer_id),
    project_id: r.project_id == null ? null : Number(r.project_id),
    stage: isStage(r.stage) ? r.stage : "new_lead",
  };
}

export type LeadDetail = LeadRow & {
  message: string | null; preferred_time: string | null; utm_json: string | null; referrer: string | null; page_url: string | null;
  lost_reason: string | null; on_hold_until: string | null; notified_at: string | null; created_by: number | null;
  buyer_name: string | null;
};

/** One lead in the actor's scope (null when missing or out of scope). */
export async function getLead(actor: CrmActor, id: number): Promise<LeadDetail | null> {
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  const s = leadScope(actor);
  const [r] = await query<LeadDetail>(
    `SELECT ${LEAD_COLS}, e.message, e.preferred_time, e.utm_json, e.referrer, e.page_url, e.lost_reason, e.on_hold_until, e.notified_at,
            e.created_by, b.full_name buyer_name
       FROM ${LEAD_FROM} LEFT JOIN buyers b ON b.id = e.buyer_id
      WHERE e.id = ? AND ${s.sql}`,
    [id, ...s.params],
  );
  return r ? normaliseLead(r) : null;
}

export type TimelineEntry = { id: number; kind: string; payload: Record<string, unknown>; created_at: string; actor: string | null };

/** The lead's activity timeline, newest first (call only after getLead succeeded for the actor). */
export async function leadTimeline(id: number, limit = 200): Promise<TimelineEntry[]> {
  const rows = await query<{ id: number; kind: string; payload_json: string | null; created_at: string; actor: string | null }>(
    `SELECT ev.id, ev.kind, ev.payload_json, ev.created_at, COALESCE(u.full_name, u.email, u.phone) actor
       FROM enquiry_events ev LEFT JOIN users u ON u.id = ev.actor_id
      WHERE ev.enquiry_id = ? ORDER BY ev.created_at DESC, ev.id DESC LIMIT ?`,
    [id, limit],
  );
  return rows.map((r) => {
    let payload: Record<string, unknown> = {};
    try {
      payload = r.payload_json ? (JSON.parse(r.payload_json) as Record<string, unknown>) : {};
    } catch {
      payload = {};
    }
    return { id: Number(r.id), kind: r.kind, payload, created_at: r.created_at, actor: r.actor };
  });
}

/** Stage history rows (who moved it, when). */
export async function leadStageHistory(id: number) {
  return query<{ id: number; from_stage: string | null; to_stage: string; reason: string | null; created_at: string; actor: string | null }>(
    `SELECT h.id, h.from_stage, h.to_stage, h.reason, h.created_at, COALESCE(u.full_name, u.email, u.phone) actor
       FROM lead_stage_history h LEFT JOIN users u ON u.id = h.actor_id WHERE h.enquiry_id = ? ORDER BY h.created_at DESC, h.id DESC`,
    [id],
  );
}

export async function leadContacts(id: number) {
  return query<{ id: number; contacted_at: string; method: string; outcome: string; notes: string | null; actor: string | null }>(
    `SELECT c.id, c.contacted_at, c.method, c.outcome, c.notes, COALESCE(u.full_name, u.email, u.phone) actor
       FROM lead_contacts c LEFT JOIN users u ON u.id = c.actor_id WHERE c.enquiry_id = ? ORDER BY c.contacted_at DESC, c.id DESC`,
    [id],
  );
}

/** Active agents and admins (the people a lead or buyer can be assigned to). */
export async function assignableStaff(): Promise<{ id: number; label: string; role: string }[]> {
  const rows = await query<{ id: number; label: string; role: string }>(
    "SELECT id, COALESCE(full_name, email, phone) label, role FROM users WHERE role IN ('agent','admin') AND is_active = 1 ORDER BY role = 'admin', label",
  );
  return rows.map((r) => ({ ...r, id: Number(r.id) }));
}

/* ---------- Kanban board ---------- */

export type BoardCard = {
  id: number; name: string; phone: string | null; stage: Stage; priority: string; lead_source: string; budget_band: string | null;
  project_name: string | null; assignee: string | null; last_contact_at: string | null; next_follow_up_at: string | null;
  stage_changed_at: string | null; created_at: string;
};

export const BOARD_LIMIT = 60;

/** Cards per stage (most recently moved first, BOARD_LIMIT per column) plus the full count per stage. */
export async function boardLeads(
  actor: CrmActor,
  where: { sql: string; params: unknown[] },
): Promise<{ cards: Record<Stage, BoardCard[]>; counts: Record<Stage, number> }> {
  const s = leadScope(actor);
  const base = `${s.sql} AND ${where.sql}`;
  const params = [...s.params, ...where.params];
  const counts = Object.fromEntries(STAGES.map((st) => [st, 0])) as Record<Stage, number>;
  for (const r of await query<{ stage: string; n: number }>(`SELECT e.stage, COUNT(*) n FROM ${LEAD_FROM} WHERE ${base} GROUP BY e.stage`, params)) {
    if (isStage(r.stage)) counts[r.stage] = Number(r.n);
  }
  // Window function keeps one round trip (MariaDB 10.2+).
  const rows = await query<BoardCard & { rn: number }>(
    `SELECT * FROM (
       SELECT e.id, e.name, e.phone, e.stage, e.priority, e.lead_source, e.budget_band, p.name project_name,
              COALESCE(u.full_name, u.email, u.phone) assignee, e.last_contact_at, e.next_follow_up_at, e.stage_changed_at, e.created_at,
              ROW_NUMBER() OVER (PARTITION BY e.stage ORDER BY FIELD(e.priority,'urgent','high','normal','low'), COALESCE(e.stage_changed_at, e.created_at) DESC, e.id DESC) rn
         FROM ${LEAD_FROM} WHERE ${base}) x
      WHERE x.rn <= ? ORDER BY x.rn`,
    [...params, BOARD_LIMIT],
  );
  const cards = Object.fromEntries(STAGES.map((st) => [st, [] as BoardCard[]])) as Record<Stage, BoardCard[]>;
  for (const r of rows) {
    if (!isStage(r.stage)) continue;
    const { rn: _rn, ...card } = r;
    void _rn;
    cards[r.stage].push({ ...card, id: Number(card.id) });
  }
  return { cards, counts };
}
