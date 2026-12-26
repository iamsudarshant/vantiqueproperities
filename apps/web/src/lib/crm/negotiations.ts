import "server-only";
import { writeAudit } from "../audit";
import { query } from "../db";
import { advanceIfEarlier } from "./leads";
import { notify } from "./notifications";
import { OFFER_STATUSES } from "./options";
import { addLeadEvent, CrmError, leadScope, lockLead, withTx, type CrmActor } from "./scope";

/**
 * Negotiation / offer records (spec §6.1 column 5). Append-only: each update is a new row, the latest row is the
 * current position, and the full history stays visible. Recording an offer moves an earlier active lead forward to
 * "Negotiation / offer". When someone other than the assignee records an update, the assignee is notified in-app.
 */
export async function addOffer(
  actor: CrmActor,
  leadId: number,
  o: { offeredPrice: number | null; expectedPrice: number | null; status: string; notes: string | null },
): Promise<{ id: number; advanced: boolean }> {
  if (!(OFFER_STATUSES as readonly string[]).includes(o.status)) throw new CrmError("invalid", "Choose an offer status.");
  if (o.offeredPrice == null && o.expectedPrice == null && !o.notes) throw new CrmError("invalid", "Enter a price or a note.");
  let notifyTo: number | null = null;
  const out = await withTx(async (conn) => {
    const lead = await lockLead(conn, actor, leadId);
    const [res] = await conn.query(
      "INSERT INTO lead_negotiations (enquiry_id, actor_id, offered_price, expected_price, offer_status, notes) VALUES (?, ?, ?, ?, ?, ?)",
      [leadId, actor.id, o.offeredPrice, o.expectedPrice, o.status, o.notes],
    );
    const id = Number((res as { insertId: number }).insertId);
    await addLeadEvent(conn, leadId, actor.id, "offer", {
      offerId: id, status: o.status, offered: o.offeredPrice, expected: o.expectedPrice, ...(o.notes ? { text: o.notes.slice(0, 2000) } : {}),
    });
    await writeAudit(conn, actor.id, "crm.negotiation.update", "enquiry", leadId, {
      after: { offerId: id, status: o.status, offered: o.offeredPrice, expected: o.expectedPrice },
    });
    const advanced = await advanceIfEarlier(conn, actor.id, lead, "negotiation", "Offer recorded");
    if (lead.assignedTo && lead.assignedTo !== actor.id) notifyTo = lead.assignedTo;
    return { id, advanced };
  });
  if (notifyTo) {
    await notify(notifyTo, {
      kind: "negotiation.update", title: `Negotiation updated on lead #${leadId}`, body: `Offer status: ${o.status.replace(/_/g, " ")}.`,
      link: `/admin/leads/${leadId}#negotiation`, entityType: "enquiry", entityId: leadId, dedupeKey: `negotiation:${out.id}`,
    }).catch((e) => console.error("[crm] notify", e));
  }
  return out;
}

export type OfferRow = {
  id: number; offered_price: number | null; expected_price: number | null; offer_status: string; notes: string | null; created_at: string; actor: string | null;
};

export async function leadOffers(leadId: number): Promise<OfferRow[]> {
  const rows = await query<OfferRow>(
    `SELECT n.id, n.offered_price, n.expected_price, n.offer_status, n.notes, n.created_at, COALESCE(u.full_name, u.email, u.phone) actor
       FROM lead_negotiations n LEFT JOIN users u ON u.id = n.actor_id WHERE n.enquiry_id = ? ORDER BY n.created_at DESC, n.id DESC`,
    [leadId],
  );
  return rows.map((r) => ({ ...r, offered_price: r.offered_price == null ? null : Number(r.offered_price), expected_price: r.expected_price == null ? null : Number(r.expected_price) }));
}

export type NegotiationRow = {
  id: number; name: string; priority: string; assignee: string | null; project_name: string | null; stage_changed_at: string | null;
  offer_status: string | null; offered_price: number | null; expected_price: number | null; last_offer_at: string | null; offers: number;
};

/** Leads in the Negotiation stage (in scope) with their latest offer. */
export async function listNegotiations(actor: CrmActor, opts: { limit: number; offset: number }) {
  const s = leadScope(actor);
  const where = `${s.sql} AND e.stage = 'negotiation'`;
  const [{ n }] = await query<{ n: number }>(`SELECT COUNT(*) n FROM enquiries e WHERE ${where}`, s.params);
  const rows = await query<NegotiationRow>(
    `SELECT e.id, e.name, e.priority, e.stage_changed_at, COALESCE(u.full_name, u.email, u.phone) assignee, p.name project_name,
            ln.offer_status, ln.offered_price, ln.expected_price, ln.created_at last_offer_at,
            (SELECT COUNT(*) FROM lead_negotiations x WHERE x.enquiry_id = e.id) offers
       FROM enquiries e LEFT JOIN users u ON u.id = e.assigned_to LEFT JOIN projects p ON p.id = e.project_id
       LEFT JOIN lead_negotiations ln ON ln.id = (SELECT MAX(id) FROM lead_negotiations y WHERE y.enquiry_id = e.id)
      WHERE ${where}
      ORDER BY COALESCE(ln.created_at, e.stage_changed_at) DESC, e.id DESC LIMIT ? OFFSET ?`,
    [...s.params, opts.limit, opts.offset],
  );
  return {
    rows: rows.map((r) => ({
      ...r, id: Number(r.id), offers: Number(r.offers),
      offered_price: r.offered_price == null ? null : Number(r.offered_price), expected_price: r.expected_price == null ? null : Number(r.expected_price),
    })),
    total: Number(n),
  };
}
