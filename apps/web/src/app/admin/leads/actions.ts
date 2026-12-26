"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import type { CrmFormState } from "@/components/crm/ActionForm";
import { assertRole } from "@/lib/authz";
import { completeFollowUp, addFollowUp } from "@/lib/crm/follow-ups";
import { addOffer } from "@/lib/crm/negotiations";
import { saveClosing, setDocumentStatus } from "@/lib/crm/closing";
import { archiveLead, createLead, logContact, markSpam, moveLeadStage, updateLeadMeta, type MoveResult } from "@/lib/crm/leads";
import {
  CONTACT_METHODS, CONTACT_OUTCOMES, istLocalToUtcSql, parseRupees, STEP_STATUSES, VERIFICATION_STATUSES,
} from "@/lib/crm/options";
import { STAGE_LABEL, isStage } from "@/lib/crm/pipeline";
import { crmErrorMessage } from "@/lib/crm/scope";
import { scheduleVisit, updateVisit } from "@/lib/crm/visits";
import { parseAssignee } from "@/lib/enquiries";
import { BUDGET_BANDS, normalizePhone } from "@/lib/enquiry-schema";

/**
 * CRM lead actions. Every action re-checks the role (assertRole) and every lib/crm function re-checks the lead's
 * scope inside its transaction, so a posted id for someone else's lead fails with "Lead not found.".
 */

const str = (form: FormData, k: string, max = 4000): string | null => {
  const v = form.get(k);
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t ? t.slice(0, max) : null;
};
const idOf = (form: FormData, k = "id"): number | null => {
  const v = form.get(k);
  if (typeof v !== "string" || !/^\d{1,15}$/.test(v)) return null;
  const n = Number(v);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
};
const fail = (message: string): CrmFormState => ({ ok: false, message });
const refresh = () => revalidatePath("/admin", "layout");

async function staff() {
  try {
    return await assertRole("agent");
  } catch {
    return null;
  }
}

/* ---------- Stage ---------- */

/** Kanban drag/drop and "Move to…" (client calls with plain arguments, validated here). */
const moveArgs = z.object({
  id: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  from: z.string().max(20),
  to: z.string().max(20),
  reason: z.string().max(300).nullable().optional(),
});

export async function moveLeadAction(id: number, from: string, to: string, reason?: string | null): Promise<MoveResult> {
  const me = await staff();
  if (!me) return { ok: false, error: "Your session has ended. Sign in again." };
  const a = moveArgs.safeParse({ id, from, to, reason: reason ?? null });
  if (!a.success) return { ok: false, error: "Invalid move." };
  const res = await moveLeadStage(me, a.data.id, a.data.from, a.data.to, { reason: a.data.reason ?? null });
  if (res.ok) refresh();
  return res;
}

export async function moveStageFormAction(_: CrmFormState, form: FormData): Promise<CrmFormState> {
  const me = await staff();
  if (!me) return fail("Not authorised.");
  const id = idOf(form);
  const from = str(form, "from", 20);
  const to = str(form, "to", 20);
  if (!id || !isStage(from) || !isStage(to)) return fail("Choose a stage.");
  if (from === to) return fail("Choose a different stage.");
  const onHold = str(form, "onHoldUntil", 10);
  const res = await moveLeadStage(me, id, from, to, { reason: str(form, "reason", 300), onHoldUntil: to === "on_hold" ? onHold : null });
  if (!res.ok) return fail(res.error);
  refresh();
  return { ok: true, message: `Moved to ${STAGE_LABEL[res.stage]}.` };
}

/* ---------- Assignment / priority / note ---------- */

export async function updateLeadMetaAction(_: CrmFormState, form: FormData): Promise<CrmFormState> {
  const me = await staff();
  if (!me) return fail("Not authorised.");
  const id = idOf(form);
  if (!id) return fail("Invalid lead.");
  try {
    const changed = await updateLeadMeta(me, id, {
      // Agents can never change assignment (also enforced in updateLeadMeta).
      assignedTo: me.role === "agent" || !form.has("assignedTo") ? undefined : parseAssignee(form.get("assignedTo")),
      priority: str(form, "priority", 10) ?? undefined,
      note: str(form, "note", 2000) ?? undefined,
    });
    refresh();
    return { ok: true, message: changed.length ? "Lead updated." : "Nothing changed." };
  } catch (e) {
    return fail(e instanceof Error && e.message === "Invalid assignee." ? e.message : crmErrorMessage(e));
  }
}

export async function markSpamAction(_: CrmFormState, form: FormData): Promise<CrmFormState> {
  const me = await staff();
  if (!me) return fail("Not authorised.");
  const id = idOf(form);
  if (!id) return fail("Invalid lead.");
  try {
    await markSpam(me, id);
    refresh();
    return { ok: true, message: "Marked as spam (moved to Lost)." };
  } catch (e) {
    return fail(crmErrorMessage(e));
  }
}

export async function archiveLeadAction(_: CrmFormState, form: FormData): Promise<CrmFormState> {
  const me = await staff();
  if (!me) return fail("Not authorised.");
  const id = idOf(form);
  if (!id) return fail("Invalid lead.");
  try {
    await archiveLead(me, id, str(form, "reason", 300));
  } catch (e) {
    return fail(crmErrorMessage(e));
  }
  refresh();
  redirect("/admin/leads");
}

/* ---------- Contact log ---------- */

export async function logContactAction(_: CrmFormState, form: FormData): Promise<CrmFormState> {
  const me = await staff();
  if (!me) return fail("Not authorised.");
  const id = idOf(form);
  if (!id) return fail("Invalid lead.");
  const method = str(form, "method", 20);
  const outcome = str(form, "outcome", 20);
  if (!(CONTACT_METHODS as readonly string[]).includes(method ?? "")) return { ok: false, fieldErrors: { method: "Choose how you contacted the buyer." } };
  if (!(CONTACT_OUTCOMES as readonly string[]).includes(outcome ?? "")) return { ok: false, fieldErrors: { outcome: "Choose the outcome." } };
  const at = str(form, "contactedAt", 20) ? istLocalToUtcSql(str(form, "contactedAt", 20)) : new Date().toISOString().slice(0, 19).replace("T", " ");
  if (!at) return { ok: false, fieldErrors: { contactedAt: "Enter a valid date and time." } };
  if (at > new Date(Date.now() + 5 * 60_000).toISOString().slice(0, 19).replace("T", " ")) return { ok: false, fieldErrors: { contactedAt: "The contact time cannot be in the future." } };
  try {
    const r = await logContact(me, id, { contactedAt: at, method: method!, outcome: outcome!, notes: str(form, "notes", 2000) });
    refresh();
    return { ok: true, message: r.advanced ? "Contact logged. The lead moved to Contacted." : "Contact logged." };
  } catch (e) {
    return fail(crmErrorMessage(e));
  }
}

/* ---------- Follow-ups ---------- */

export async function addFollowUpAction(_: CrmFormState, form: FormData): Promise<CrmFormState> {
  const me = await staff();
  if (!me) return fail("Not authorised.");
  const id = idOf(form);
  if (!id) return fail("Invalid lead.");
  const due = istLocalToUtcSql(str(form, "dueAt", 20));
  if (!due) return { ok: false, fieldErrors: { dueAt: "Enter the follow-up date and time." } };
  try {
    await addFollowUp(me, id, {
      dueAt: due, type: str(form, "type", 20) ?? "call", notes: str(form, "notes", 2000),
      assignedTo: me.role === "agent" || !form.has("assignedTo") ? undefined : parseAssignee(form.get("assignedTo")),
    });
    refresh();
    return { ok: true, message: "Follow-up scheduled." };
  } catch (e) {
    return fail(e instanceof Error && e.message === "Invalid assignee." ? e.message : crmErrorMessage(e));
  }
}

export async function completeFollowUpAction(_: CrmFormState, form: FormData): Promise<CrmFormState> {
  const me = await staff();
  if (!me) return fail("Not authorised.");
  const id = idOf(form, "followUpId");
  if (!id) return fail("Invalid follow-up.");
  try {
    await completeFollowUp(me, id, { status: str(form, "status", 20) ?? "done", outcomeNotes: str(form, "outcomeNotes", 2000) });
    refresh();
    return { ok: true, message: "Follow-up closed." };
  } catch (e) {
    return fail(crmErrorMessage(e));
  }
}

/* ---------- Site visits ---------- */

export async function scheduleVisitAction(_: CrmFormState, form: FormData): Promise<CrmFormState> {
  const me = await staff();
  if (!me) return fail("Not authorised.");
  const id = idOf(form);
  if (!id) return fail("Invalid lead.");
  const at = istLocalToUtcSql(str(form, "visitAt", 20));
  if (!at) return { ok: false, fieldErrors: { visitAt: "Enter the visit date and time." } };
  try {
    const r = await scheduleVisit(me, id, {
      visitAt: at, projectRef: str(form, "project", 300), notes: str(form, "notes", 2000),
      assignedTo: me.role === "agent" || !form.has("assignedTo") ? undefined : parseAssignee(form.get("assignedTo")),
    });
    refresh();
    return { ok: true, message: r.advanced ? "Visit scheduled. The lead moved to Site visit scheduled." : "Visit scheduled." };
  } catch (e) {
    return fail(e instanceof Error && e.message === "Invalid assignee." ? e.message : crmErrorMessage(e));
  }
}

export async function updateVisitAction(_: CrmFormState, form: FormData): Promise<CrmFormState> {
  const me = await staff();
  if (!me) return fail("Not authorised.");
  const id = idOf(form, "visitId");
  if (!id) return fail("Invalid visit.");
  const status = str(form, "status", 20) ?? "";
  const newAtRaw = str(form, "newVisitAt", 20);
  const newAt = newAtRaw ? istLocalToUtcSql(newAtRaw) : null;
  if (newAtRaw && !newAt) return { ok: false, fieldErrors: { newVisitAt: "Enter a valid new date and time." } };
  try {
    await updateVisit(me, id, { status, feedback: str(form, "feedback", 2000), newVisitAt: status === "rescheduled" ? newAt : null });
    refresh();
    return { ok: true, message: "Visit updated." };
  } catch (e) {
    return fail(crmErrorMessage(e));
  }
}

/* ---------- Negotiation ---------- */

export async function addOfferAction(_: CrmFormState, form: FormData): Promise<CrmFormState> {
  const me = await staff();
  if (!me) return fail("Not authorised.");
  const id = idOf(form);
  if (!id) return fail("Invalid lead.");
  const offeredRaw = str(form, "offeredPrice", 30);
  const expectedRaw = str(form, "expectedPrice", 30);
  const offered = parseRupees(offeredRaw ?? "");
  const expected = parseRupees(expectedRaw ?? "");
  const fieldErrors: Record<string, string> = {};
  if (offeredRaw && offered == null) fieldErrors.offeredPrice = "Enter the offered price in rupees (e.g. 85,00,000 or 85 L).";
  if (expectedRaw && expected == null) fieldErrors.expectedPrice = "Enter the expected price in rupees (e.g. 90,00,000 or 0.9 Cr).";
  if (Object.keys(fieldErrors).length) return { ok: false, fieldErrors };
  try {
    const r = await addOffer(me, id, { offeredPrice: offered, expectedPrice: expected, status: str(form, "status", 20) ?? "discussing", notes: str(form, "notes", 2000) });
    refresh();
    return { ok: true, message: r.advanced ? "Negotiation recorded. The lead moved to Negotiation / offer." : "Negotiation recorded." };
  } catch (e) {
    return fail(crmErrorMessage(e));
  }
}

/* ---------- Documentation & closing ---------- */

export async function saveClosingAction(_: CrmFormState, form: FormData): Promise<CrmFormState> {
  const me = await staff();
  if (!me) return fail("Not authorised.");
  const id = idOf(form);
  if (!id) return fail("Invalid lead.");
  const pick = (k: string, allowed: readonly string[], dflt: string) => {
    const v = str(form, k, 20);
    return v && allowed.includes(v) ? v : dflt;
  };
  try {
    await saveClosing(me, id, {
      verificationStatus: pick("verificationStatus", VERIFICATION_STATUSES, "pending"),
      bookingStatus: pick("bookingStatus", STEP_STATUSES, "not_started"),
      agreementStatus: pick("agreementStatus", STEP_STATUSES, "not_started"),
      paymentStatus: pick("paymentStatus", STEP_STATUSES, "not_started"),
      expectedClosingDate: str(form, "expectedClosingDate", 10),
      actualClosingDate: str(form, "actualClosingDate", 10),
      notes: str(form, "notes", 2000),
    });
    refresh();
    return { ok: true, message: "Closing details saved." };
  } catch (e) {
    return fail(crmErrorMessage(e));
  }
}

export async function setDocumentAction(_: CrmFormState, form: FormData): Promise<CrmFormState> {
  const me = await staff();
  if (!me) return fail("Not authorised.");
  const id = idOf(form);
  if (!id) return fail("Invalid lead.");
  const custom = str(form, "customDoc", 60);
  try {
    await setDocumentStatus(me, id, custom ?? str(form, "docType", 60) ?? "", str(form, "status", 20) ?? "", str(form, "notes", 500));
    refresh();
    return { ok: true, message: "Document status saved." };
  } catch (e) {
    return fail(crmErrorMessage(e));
  }
}

/* ---------- New lead (editors and admins) ---------- */

export async function createLeadAction(_: CrmFormState, form: FormData): Promise<CrmFormState> {
  const me = await staff();
  if (!me) return fail("Not authorised.");
  if (me.role === "agent") return fail("Only editors and admins can add leads.");
  const buyerId = idOf(form, "buyerId");
  const fieldErrors: Record<string, string> = {};
  let buyer: { name: string; phone: string | null; email: string | null } | undefined;
  if (!buyerId) {
    const name = str(form, "name", 200);
    const phoneRaw = str(form, "phone", 20);
    const email = str(form, "email", 254)?.toLowerCase() ?? null;
    const phone = phoneRaw ? normalizePhone(phoneRaw) : null;
    if (!name || name.length < 2) fieldErrors.name = "Enter the buyer's name.";
    if (phoneRaw && !phone) fieldErrors.phone = "Enter a valid mobile number.";
    if (email && !z.email().safeParse(email).success) fieldErrors.email = "Enter a valid email.";
    if (!phone && !email && !fieldErrors.phone) fieldErrors.phone = "Give a phone number or an email.";
    buyer = { name: name ?? "", phone, email };
  }
  if (Object.keys(fieldErrors).length) return { ok: false, fieldErrors };
  let id: number;
  try {
    id = await createLead(me, {
      buyerId, buyer, projectRef: str(form, "project", 300), enquiryType: str(form, "enquiryType", 20) ?? "general",
      source: str(form, "source", 40) ?? "walk_in", priority: str(form, "priority", 10) ?? "normal", message: str(form, "message", 1000),
      budgetBand: (BUDGET_BANDS as readonly string[]).includes(str(form, "budgetBand", 40) ?? "") ? str(form, "budgetBand", 40) : null,
      assignedTo: parseAssignee(form.get("assignedTo")),
    });
  } catch (e) {
    return fail(e instanceof Error && e.message === "Invalid assignee." ? e.message : crmErrorMessage(e));
  }
  refresh();
  redirect(`/admin/leads/${id}`);
}
