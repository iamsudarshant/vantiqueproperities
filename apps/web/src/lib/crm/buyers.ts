import "server-only";
import type { PoolConnection, ResultSetHeader, RowDataPacket } from "@/lib/pg-compat";
import { z } from "zod";
import { writeAudit } from "../audit";
import { query } from "../db";
import { BUDGET_BANDS, normalizePhone } from "../enquiry-schema";
import { LEAD_SOURCES } from "./pipeline";
import { FUNDING_PREFERENCES, PROPERTY_TYPES, PURCHASE_PURPOSES } from "./options";
import { assertAssignable, buyerScope, canManageCrm, CrmError, isAdmin, leadScope, withTx, type CrmActor } from "./scope";

/**
 * Buyers / customers (spec §5.1). A buyer is one person, deduplicated by a unique normalised (E.164) phone number
 * (owner decision 7: family members sharing a number become one buyer). Email-only buyers are matched by email.
 * Leads (enquiries) point at their buyer through enquiries.buyer_id.
 */

/**
 * Finds the buyer for this phone/email or creates one. Runs inside the caller's transaction. Returns the buyer id.
 *
 * - Phone (unique, owner decision 7): a plain read, then a plain INSERT; a concurrent insert of the same new phone
 *   makes this INSERT wait and then insert nothing (ON CONFLICT DO NOTHING, which keeps the PostgreSQL transaction
 *   usable), after which the committed row is re-read with a locking read. No `SELECT ... FOR UPDATE` on a missing key, so two submissions never share a gap
 *   lock and deadlock each other.
 * - Email only: matches any buyer with that email, preferring live ones, then email-only ones, then the lowest id.
 *   The email index is not unique, so two simultaneous first enquiries from one new email can still create two
 *   buyers (staff can merge them); no enquiry is lost.
 * - Public enquiries (`createdBy` null) never change an existing buyer: the visitor's phone and email are unverified,
 *   so the typed email stays on the enquiry row only and an archived buyer stays archived (`archived: true` tells the
 *   caller to note it). Staff-created leads fill a missing email and restore an archived buyer, audited as
 *   `crm.buyer.restore`.
 */
export async function findOrCreateBuyer(
  conn: PoolConnection,
  b: { name: string; phone?: string | null; email?: string | null; budgetBand?: string | null; source?: string | null; createdBy?: number | null },
): Promise<{ id: number; created: boolean; archived: boolean }> {
  const phone = b.phone ? normalizePhone(b.phone) : null;
  const email = b.email?.trim().toLowerCase() || null;
  if (!phone && !email) throw new CrmError("invalid", "A buyer needs a phone number or an email.");
  const byStaff = b.createdBy != null;

  const existing = async (locking: boolean): Promise<RowDataPacket | undefined> => {
    const lock = locking ? " FOR UPDATE" : "";
    if (phone) return (await conn.query<RowDataPacket[]>(`SELECT id, email, deleted_at FROM buyers WHERE phone = ?${lock}`, [phone]))[0][0];
    return (
      await conn.query<RowDataPacket[]>(
        `SELECT id, email, deleted_at FROM buyers WHERE email = ? ORDER BY deleted_at IS NOT NULL, phone IS NOT NULL, id LIMIT 1${lock}`,
        [email],
      )
    )[0][0];
  };

  const linkExisting = async (found: RowDataPacket): Promise<{ id: number; created: boolean; archived: boolean }> => {
    const id = Number(found.id);
    const archived = found.deleted_at != null;
    if (!byStaff) return { id, created: false, archived };
    if (archived || (email && !found.email)) {
      await conn.query("UPDATE buyers SET deleted_at = NULL, email = COALESCE(email, ?) WHERE id = ?", [email, id]);
      if (archived) {
        await writeAudit(conn, b.createdBy ?? null, "crm.buyer.restore", "buyer", id, {
          before: { archived: true }, after: { archived: false, reason: "new lead" },
        });
      }
    }
    return { id, created: false, archived: false };
  };

  const found = await existing(false);
  if (found) return linkExisting(found);

  const [res] = await conn.query<ResultSetHeader>(
    "INSERT IGNORE INTO buyers (full_name, phone, email, budget_band, lead_source, created_by) VALUES (?, ?, ?, ?, ?, ?)",
    [b.name.trim().slice(0, 200), phone, email, b.budgetBand ?? null, (b.source ?? "website").slice(0, 40), b.createdBy ?? null],
  );
  if (res.affectedRows === 0) {
    // Another transaction created this phone's buyer meanwhile (it has committed by now: our INSERT waited for it).
    const raced = phone ? await existing(true) : undefined;
    if (!raced) throw new Error("Could not create the buyer record. Please try again.");
    return linkExisting(raced);
  }
  const id = Number(res.insertId);
  await writeAudit(conn, b.createdBy ?? null, "crm.buyer.create", "buyer", id, { after: { source: b.source ?? "website", auto: true } });
  return { id, created: true, archived: false };
}

/* ---------- Validation ---------- */

const optText = (max: number) => z.string().trim().max(max).optional().transform((s) => s || null);
const optEnum = <T extends readonly [string, ...string[]]>(vals: T) =>
  z.enum(vals).optional().or(z.literal("").transform(() => undefined)).transform((v) => v ?? null);
const phoneField = (msg: string) =>
  z.string().trim().max(20).optional().transform((s, ctx) => {
    if (!s) return null;
    const n = normalizePhone(s);
    if (!n) ctx.addIssue({ code: "custom", message: msg });
    return n;
  });

export const buyerSchema = z
  .object({
    fullName: z.string().trim().min(2, "Enter the buyer's name.").max(200),
    phone: phoneField("Enter a valid mobile number."),
    email: z.string().trim().max(254).optional().transform((s, ctx) => {
      if (!s) return null;
      if (!z.email().safeParse(s).success) ctx.addIssue({ code: "custom", message: "Enter a valid email." });
      return s.toLowerCase();
    }),
    whatsapp: phoneField("Enter a valid WhatsApp number."),
    preferredLocation: optText(200),
    preferredPropertyType: optEnum(PROPERTY_TYPES as unknown as readonly [string, ...string[]]),
    budgetBand: optEnum(BUDGET_BANDS as unknown as readonly [string, ...string[]]),
    purchasePurpose: optEnum(PURCHASE_PURPOSES),
    fundingPreference: optEnum(FUNDING_PREFERENCES),
    leadSource: z.enum(LEAD_SOURCES).default("walk_in"),
    notes: optText(4000),
  })
  .refine((v) => v.phone || v.email, { message: "Give a phone number or an email.", path: ["phone"] });
export type BuyerInput = z.infer<typeof buyerSchema>;

/** Form → buyer input; returns field errors in the shape the admin forms show. */
export function parseBuyerForm(form: FormData): { ok: true; data: BuyerInput } | { ok: false; fieldErrors: Record<string, string> } {
  const s = (k: string) => {
    const v = form.get(k);
    return typeof v === "string" ? v : undefined;
  };
  const r = buyerSchema.safeParse({
    fullName: s("fullName") ?? "", phone: s("phone"), email: s("email"), whatsapp: s("whatsapp"),
    preferredLocation: s("preferredLocation"), preferredPropertyType: s("preferredPropertyType") ?? "", budgetBand: s("budgetBand") ?? "",
    purchasePurpose: s("purchasePurpose") ?? "", fundingPreference: s("fundingPreference") ?? "", leadSource: s("leadSource") || undefined,
    notes: s("notes"),
  });
  if (r.success) return { ok: true, data: r.data };
  const fieldErrors: Record<string, string> = {};
  for (const i of r.error.issues) fieldErrors[String(i.path[0] ?? "form")] ??= i.message;
  return { ok: false, fieldErrors };
}

/* ---------- Writes ---------- */

const COLS: [keyof BuyerInput, string][] = [
  ["fullName", "full_name"], ["phone", "phone"], ["email", "email"], ["whatsapp", "whatsapp"], ["preferredLocation", "preferred_location"],
  ["preferredPropertyType", "preferred_property_type"], ["budgetBand", "budget_band"], ["purchasePurpose", "purchase_purpose"],
  ["fundingPreference", "funding_preference"], ["leadSource", "lead_source"], ["notes", "notes"],
];

async function phoneTaken(conn: PoolConnection, phone: string | null, exceptId: number | null): Promise<number | null> {
  if (!phone) return null;
  const [[r]] = await conn.query<RowDataPacket[]>("SELECT id FROM buyers WHERE phone = ? AND id <> ?", [phone, exceptId ?? 0]);
  return r ? Number(r.id) : null;
}

/** Creates a buyer (editors and admins). */
export async function createBuyer(actor: CrmActor, input: BuyerInput, assignedTo: number | null): Promise<number> {
  if (!canManageCrm(actor)) throw new CrmError("forbidden", "Only editors and admins can add buyers.");
  return withTx(async (conn) => {
    const dup = await phoneTaken(conn, input.phone, null);
    if (dup) throw new CrmError("conflict", `A buyer with this phone number already exists (buyer #${dup}).`);
    if (assignedTo != null) await assertAssignable(conn, assignedTo);
    const [res] = await conn.query(
      `INSERT INTO buyers (${COLS.map(([, c]) => c).join(", ")}, assigned_to, created_by) VALUES (${COLS.map(() => "?").join(", ")}, ?, ?)`,
      [...COLS.map(([k]) => input[k] ?? null), assignedTo, actor.id],
    );
    const id = Number((res as { insertId: number }).insertId);
    await writeAudit(conn, actor.id, "crm.buyer.create", "buyer", id, { after: { ...input, assignedTo } });
    return id;
  });
}

/**
 * Updates a buyer's details. Editors/admins may change anything (including the assignee, when `assignedTo` is not
 * undefined); an agent may update buyers in their scope but never reassign them.
 */
export async function updateBuyer(actor: CrmActor, id: number, input: BuyerInput, assignedTo?: number | null): Promise<void> {
  await withTx(async (conn) => {
    const scope = buyerScope(actor);
    const [[before]] = await conn.query<RowDataPacket[]>(`SELECT * FROM buyers b WHERE b.id = ? AND ${scope.sql} FOR UPDATE`, [id, ...scope.params]);
    if (!before) throw new CrmError("not_found", "Buyer not found.");
    const dup = await phoneTaken(conn, input.phone, id);
    if (dup) throw new CrmError("conflict", `Another buyer already has this phone number (buyer #${dup}).`);
    const sets = COLS.map(([, c]) => `${c} = ?`);
    const params: unknown[] = COLS.map(([k]) => input[k] ?? null);
    const reassign = canManageCrm(actor) && assignedTo !== undefined && (before.assigned_to == null ? null : Number(before.assigned_to)) !== assignedTo;
    if (reassign) {
      if (assignedTo != null) await assertAssignable(conn, assignedTo);
      sets.push("assigned_to = ?");
      params.push(assignedTo);
    }
    await conn.query(`UPDATE buyers SET ${sets.join(", ")} WHERE id = ?`, [...params, id]);
    const changed: Record<string, { before: unknown; after: unknown }> = {};
    for (const [k, c] of COLS) if ((before[c] ?? null) !== (input[k] ?? null)) changed[k] = { before: before[c] ?? null, after: input[k] ?? null };
    if (reassign) changed.assignedTo = { before: before.assigned_to, after: assignedTo };
    if (Object.keys(changed).length) {
      await writeAudit(conn, actor.id, reassign ? "crm.buyer.assign" : "crm.buyer.update", "buyer", id, {
        before: Object.fromEntries(Object.entries(changed).map(([k, v]) => [k, v.before])),
        after: Object.fromEntries(Object.entries(changed).map(([k, v]) => [k, v.after])),
      });
    }
  });
}

/** Archives (soft-deletes) a buyer. Admins only; their leads are kept. */
export async function archiveBuyer(actor: CrmActor, id: number): Promise<void> {
  if (!isAdmin(actor)) throw new CrmError("forbidden", "Only an administrator can archive a buyer.");
  await withTx(async (conn) => {
    const [res] = await conn.query("UPDATE buyers SET deleted_at = UTC_TIMESTAMP() WHERE id = ? AND deleted_at IS NULL", [id]);
    if (!(res as { affectedRows: number }).affectedRows) throw new CrmError("not_found", "Buyer not found.");
    await writeAudit(conn, actor.id, "crm.buyer.archive", "buyer", id, { after: { archived: true } });
  });
}

/** Resolves a project reference typed by staff: a slug, a project URL or a MahaRERA id. */
export async function resolveProject(ref: string | null | undefined): Promise<{ id: number; name: string; slug: string } | null> {
  const s = (ref ?? "").trim();
  if (!s) return null;
  const slug = s.match(/\/projects\/([a-z0-9-]{1,220})/i)?.[1] ?? s;
  if (/^[a-z0-9-]{1,220}$/i.test(slug)) {
    const [p] = await query<{ id: number; name: string; slug: string }>("SELECT id, name, slug FROM projects WHERE slug = ?", [slug.toLowerCase()]);
    if (p) return { ...p, id: Number(p.id) };
  }
  const [r] = await query<{ id: number; name: string; slug: string }>(
    "SELECT p.id, p.name, p.slug FROM rera_registrations r JOIN projects p ON p.id = r.project_id WHERE r.rera_id = ? LIMIT 1",
    [s.toUpperCase()],
  );
  return r ? { ...r, id: Number(r.id) } : null;
}

export const BUYER_PROJECT_RELATIONS = ["interested", "preferred", "visited", "booked"] as const;

/** Links a buyer to a project (preferred / interested / visited / booked). */
export async function linkBuyerProject(actor: CrmActor, buyerId: number, projectRef: string, relation: string): Promise<string> {
  if (!(BUYER_PROJECT_RELATIONS as readonly string[]).includes(relation)) throw new CrmError("invalid", "Choose how the buyer relates to the project.");
  const project = await resolveProject(projectRef);
  if (!project) throw new CrmError("invalid", "No project matches that slug, link or MahaRERA number.");
  await withTx(async (conn) => {
    const scope = buyerScope(actor);
    const [[b]] = await conn.query<RowDataPacket[]>(`SELECT b.id FROM buyers b WHERE b.id = ? AND ${scope.sql} FOR UPDATE`, [buyerId, ...scope.params]);
    if (!b) throw new CrmError("not_found", "Buyer not found.");
    await conn.query(
      `INSERT INTO buyer_projects (buyer_id, project_id, relation, created_by) VALUES (?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE relation = VALUES(relation)`,
      [buyerId, project.id, relation, actor.id],
    );
    await writeAudit(conn, actor.id, "crm.buyer.project", "buyer", buyerId, { after: { projectId: project.id, relation } });
  });
  return project.name;
}

/* ---------- Reads ---------- */

export type BuyerRow = {
  id: number; full_name: string; phone: string | null; email: string | null; lead_source: string; budget_band: string | null;
  preferred_location: string | null; assigned_to: number | null; assignee: string | null; created_at: string;
  leads: number; open_leads: number; last_contact_at: string | null; next_follow_up_at: string | null; latest_stage: string | null;
};

export const BUYER_SORTS = { created: "b.created_at", name: "b.full_name", last_contact: "last_contact_at", next_follow_up: "next_follow_up_at" } as const;

/** Paged buyer list in the actor's scope. `where` adds already-parameterised filters on alias b. */
export async function listBuyers(
  actor: CrmActor,
  opts: { where: { sql: string; params: unknown[] }; sort: keyof typeof BUYER_SORTS; dir: "asc" | "desc"; limit: number; offset: number },
): Promise<{ rows: BuyerRow[]; total: number }> {
  const scope = buyerScope(actor);
  const leadsIn = leadScope(actor, "e");
  const where = `${scope.sql} AND ${opts.where.sql}`;
  const params = [...scope.params, ...opts.where.params];
  const [{ n }] = await query<{ n: number }>(`SELECT COUNT(*) n FROM buyers b WHERE ${where}`, params);
  const dir = opts.dir === "asc" ? "ASC" : "DESC";
  const rows = await query<BuyerRow>(
    `SELECT b.id, b.full_name, b.phone, b.email, b.lead_source, b.budget_band, b.preferred_location, b.assigned_to, b.created_at,
            COALESCE(u.full_name, u.email, u.phone) assignee,
            (SELECT COUNT(*) FROM enquiries e WHERE e.buyer_id = b.id AND ${leadsIn.sql}) leads,
            (SELECT COUNT(*) FROM enquiries e WHERE e.buyer_id = b.id AND ${leadsIn.sql} AND e.stage NOT IN ('won','lost')) open_leads,
            (SELECT MAX(e.last_contact_at) FROM enquiries e WHERE e.buyer_id = b.id AND ${leadsIn.sql}) last_contact_at,
            (SELECT MIN(e.next_follow_up_at) FROM enquiries e WHERE e.buyer_id = b.id AND ${leadsIn.sql}) next_follow_up_at,
            (SELECT e.stage FROM enquiries e WHERE e.buyer_id = b.id AND ${leadsIn.sql} ORDER BY e.id DESC LIMIT 1) latest_stage
       FROM buyers b LEFT JOIN users u ON u.id = b.assigned_to
      WHERE ${where}
      ORDER BY ${BUYER_SORTS[opts.sort]} ${dir} NULLS LAST, b.id DESC
      LIMIT ? OFFSET ?`,
    [...leadsIn.params, ...leadsIn.params, ...leadsIn.params, ...leadsIn.params, ...leadsIn.params, ...params, opts.limit, opts.offset],
  );
  return { rows, total: Number(n) };
}

export type BuyerDetail = {
  id: number; full_name: string; phone: string | null; email: string | null; whatsapp: string | null; preferred_location: string | null;
  preferred_property_type: string | null; budget_band: string | null; purchase_purpose: string | null; funding_preference: string | null;
  lead_source: string; assigned_to: number | null; assignee: string | null; notes: string | null; created_at: string; updated_at: string;
};

/** One buyer in the actor's scope, or null. */
export async function getBuyer(actor: CrmActor, id: number): Promise<BuyerDetail | null> {
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  const scope = buyerScope(actor);
  const [b] = await query<BuyerDetail>(
    `SELECT b.id, b.full_name, b.phone, b.email, b.whatsapp, b.preferred_location, b.preferred_property_type, b.budget_band,
            b.purchase_purpose, b.funding_preference, b.lead_source, b.assigned_to, b.notes, b.created_at, b.updated_at,
            COALESCE(u.full_name, u.email, u.phone) assignee
       FROM buyers b LEFT JOIN users u ON u.id = b.assigned_to
      WHERE b.id = ? AND ${scope.sql}`,
    [id, ...scope.params],
  );
  return b ?? null;
}

/** Projects linked to a buyer. */
export async function buyerProjects(buyerId: number) {
  return query<{ project_id: number; name: string; slug: string; relation: string; created_at: string }>(
    `SELECT bp.project_id, p.name, p.slug, bp.relation, bp.created_at
       FROM buyer_projects bp JOIN projects p ON p.id = bp.project_id WHERE bp.buyer_id = ? ORDER BY bp.created_at DESC`,
    [buyerId],
  );
}
