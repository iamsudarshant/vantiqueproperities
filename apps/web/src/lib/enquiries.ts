import "server-only";
import type { ResultSetHeader } from "@/lib/pg-compat";
import { writeAudit } from "./audit";
import { findOrCreateBuyer } from "./crm/buyers";
import { ENQUIRY_STATUSES, LEAD_SOURCES } from "./crm/pipeline";
import { addLeadEvent } from "./crm/scope";
import { pool, query } from "./db";
import { env } from "./env";
import { keyedHash } from "./crypto";
import { displayName } from "./format";
import type { EnquiryInput } from "./enquiry-schema";
import { sendLeadEmail } from "./outbox";

export { ENQUIRY_STATUSES };

const ER_LOCK_DEADLOCK = 1213;

/** Lead source for a public enquiry: ctx.leadSource when valid, else contact_form for "Contact us" messages, else website. */
export function leadSourceFor(input: { subject?: string }, ctxSource?: string | null): string {
  if (ctxSource && (LEAD_SOURCES as readonly string[]).includes(ctxSource)) return ctxSource;
  return input.subject ? "contact_form" : "website";
}

/**
 * Stores an enquiry (consent required) as a CRM lead and emails the sales inbox. Returns the enquiry id.
 * In one transaction: find or create the buyer (deduplicated by phone, else email), insert the enquiry in stage
 * "new_lead", link the buyer to the project, write the timeline event, the stage history row and the audit row.
 * The email is sent after the commit. No auto-assignment (owner decision 6).
 */
export async function createEnquiry(
  input: EnquiryInput & { subject?: string },
  ctx: { ip: string; userId: number | null; referrer: string | null; leadSource?: string | null },
): Promise<number> {
  let project: { id: number; name: string; slug: string; rera: string | null } | null = null;
  if (input.projectSlug) {
    const [p] = await query<{ id: number; name: string; slug: string; rera: string | null }>(
      `SELECT p.id, p.name, p.slug, (SELECT GROUP_CONCAT(rera_id SEPARATOR ', ') FROM rera_registrations r WHERE r.project_id = p.id) rera
         FROM projects p WHERE p.slug = ? AND p.is_published = 1`,
      [input.projectSlug],
    );
    project = p ? { ...p, id: Number(p.id), name: displayName(p.name) } : null;
  }
  const source = leadSourceFor(input, ctx.leadSource);
  const save = async (): Promise<number> => {
    const conn = await pool().getConnection();
    try {
      await conn.beginTransaction();
      const buyer = await findOrCreateBuyer(conn, {
        name: input.name, phone: input.phone ?? null, email: input.email ?? null, budgetBand: input.budgetBand ?? null, source, createdBy: null,
      });
      const [res] = await conn.query<ResultSetHeader>(
        `INSERT INTO enquiries (project_id, user_id, buyer_id, name, phone, email, enquiry_type, subject, budget_band, preferred_time, message, consent,
                                utm_json, referrer, page_url, ip_hash, stage, stage_changed_at, lead_source)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, 'new_lead', UTC_TIMESTAMP(), ?)`,
        [
          project?.id ?? null, ctx.userId, buyer.id, input.name, input.phone ?? null, input.email ?? null, input.enquiryType, input.subject?.slice(0, 150) || null,
          input.budgetBand ?? null, input.preferredTime || null, input.message || null, input.utm ? JSON.stringify(input.utm) : null,
          ctx.referrer?.slice(0, 1000) ?? null, input.pageUrl?.slice(0, 1000) ?? null, keyedHash(ctx.ip, env().AUTH_SECRET), source,
        ],
      );
      const leadId = res.insertId;
      // An archived buyer is linked but stays archived (public input never changes a buyer); the timeline says so.
      await addLeadEvent(conn, leadId, null, "created", { type: input.enquiryType, source, ...(buyer.archived ? { buyerArchived: true } : {}) });
      await conn.query("INSERT INTO lead_stage_history (enquiry_id, from_stage, to_stage, actor_id, reason) VALUES (?, NULL, 'new_lead', NULL, ?)", [leadId, source]);
      if (project) {
        await conn.query("INSERT IGNORE INTO buyer_projects (buyer_id, project_id, relation) VALUES (?, ?, 'interested')", [buyer.id, project.id]);
      }
      await writeAudit(conn, ctx.userId, "crm.lead.create", "enquiry", leadId, {
        after: { buyerId: buyer.id, newBuyer: buyer.created, buyerArchived: buyer.archived, projectId: project?.id ?? null, source, type: input.enquiryType },
      });
      await conn.commit();
      return leadId;
    } catch (err) {
      await conn.rollback().catch(() => {});
      throw err;
    } finally {
      conn.release();
    }
  };
  let id: number;
  try {
    id = await save();
  } catch (err) {
    // InnoDB picks a deadlock victim and rolls its whole transaction back; one retry saves the enquiry.
    if ((err as { errno?: number }).errno !== ER_LOCK_DEADLOCK) throw err;
    id = await save();
  }

  // Sales-inbox email after the commit. A failure is retried with backoff by the outbox (lib/outbox.ts).
  await sendLeadEmail(id).catch((err) => console.error("[enquiry] notify failed:", err instanceof Error ? err.message : err));
  return id;
}

/** Roles an enquiry may be assigned to. */
export const ASSIGNABLE_ROLES = ["agent", "admin"] as const;

/**
 * Parses a posted assignee value: "" → null (unassign), a positive integer id → that id, anything else → throws.
 */
export function parseAssignee(raw: unknown): number | null {
  const s = typeof raw === "string" ? raw.trim() : "";
  if (s === "") return null;
  if (!/^\d{1,15}$/.test(s)) throw new Error("Invalid assignee.");
  const n = Number(s);
  if (!Number.isSafeInteger(n) || n <= 0) throw new Error("Invalid assignee.");
  return n;
}
