"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import type { CrmFormState } from "@/components/crm/ActionForm";
import { assertRole } from "@/lib/authz";
import { query } from "@/lib/db";
import { createLead, moveLeadStage } from "@/lib/crm/leads";
import { ACTIVE_STAGES, LEAD_SOURCES, STAGE_LABEL } from "@/lib/crm/pipeline";
import { crmErrorMessage } from "@/lib/crm/scope";
import { parseAssignee } from "@/lib/enquiries";
import { normalizePhone } from "@/lib/enquiry-schema";

/**
 * "Add lead" from the Visitors & leads section of /admin/projects/[id]. Editors and admins only (as createLead).
 * The lead is created through lib/crm/leads createLead (buyer dedupe by phone, stage history, timeline, audit), for
 * the project named by the posted id (looked up here, never trusted as a slug); a chosen initial stage other than
 * New lead is then applied through moveLeadStage, so the CRM transition rules and audit apply unchanged.
 * Updating a lead from that section reuses the lead-page actions in app/admin/leads/actions.ts.
 */

const opt = (max: number) => z.string().trim().max(max).optional().transform((v) => (v ? v : undefined));

const schema = z.object({
  projectId: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  name: z.string().trim().min(2, "Enter the buyer's name.").max(200),
  phone: opt(20),
  email: opt(254),
  source: z.enum(LEAD_SOURCES, { error: "Choose where the lead came from." }),
  stage: z.enum(ACTIVE_STAGES, { error: "Choose a starting stage." }),
  note: opt(1000),
  assignedTo: z.string().trim().max(20).optional(),
});

export async function addProjectLeadAction(_: CrmFormState, form: FormData): Promise<CrmFormState> {
  let me;
  try {
    me = await assertRole("editor");
  } catch {
    return { ok: false, message: "Only editors and admins can add leads." };
  }
  const raw = Object.fromEntries(["projectId", "name", "phone", "email", "source", "stage", "note", "assignedTo"].map((k) => [k, form.get(k) ?? undefined]));
  const p = schema.safeParse(Object.fromEntries(Object.entries(raw).filter(([, v]) => typeof v === "string")));
  if (!p.success) {
    const fieldErrors: Record<string, string> = {};
    for (const i of p.error.issues) fieldErrors[String(i.path[0] ?? "form")] ??= i.message;
    return { ok: false, fieldErrors };
  }
  const d = p.data;
  const fieldErrors: Record<string, string> = {};
  const phone = d.phone ? normalizePhone(d.phone) : null;
  const email = d.email?.toLowerCase() ?? null;
  if (d.phone && !phone) fieldErrors.phone = "Enter a valid mobile number.";
  if (email && !z.email().safeParse(email).success) fieldErrors.email = "Enter a valid email.";
  if (!phone && !email && !fieldErrors.phone) fieldErrors.phone = "Give a phone number or an email.";
  let assignedTo: number | null = null;
  try {
    assignedTo = parseAssignee(d.assignedTo ?? "");
  } catch {
    fieldErrors.assignedTo = "Invalid assignee.";
  }
  if (Object.keys(fieldErrors).length) return { ok: false, fieldErrors };

  const [project] = await query<{ slug: string }>("SELECT slug FROM projects WHERE id = ?", [d.projectId]);
  if (!project) return { ok: false, message: "Project not found." };

  let id: number;
  try {
    id = await createLead(me, {
      buyer: { name: d.name, phone, email }, projectRef: project.slug, enquiryType: "general", source: d.source, priority: "normal",
      message: d.note ?? null, budgetBand: null, assignedTo,
    });
  } catch (e) {
    return { ok: false, message: crmErrorMessage(e) };
  }
  let msg = `Lead #${id} added.`;
  if (d.stage !== "new_lead") {
    const r = await moveLeadStage(me, id, "new_lead", d.stage, { reason: "Starting stage set when the lead was added" });
    msg = r.ok ? `Lead #${id} added in ${STAGE_LABEL[d.stage]}.` : `Lead #${id} added as New lead; the stage could not be set: ${r.error}`;
  }
  revalidatePath("/admin", "layout");
  return { ok: true, message: msg };
}
