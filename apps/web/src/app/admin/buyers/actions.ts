"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { CrmFormState } from "@/components/crm/ActionForm";
import { assertRole } from "@/lib/authz";
import { archiveBuyer, createBuyer, linkBuyerProject, parseBuyerForm, updateBuyer } from "@/lib/crm/buyers";
import { crmErrorMessage } from "@/lib/crm/scope";
import { parseAssignee } from "@/lib/enquiries";

/** Buyer actions. Role is re-checked here and scope inside lib/crm/buyers.ts (agents: their own buyers only). */

async function staff() {
  try {
    return await assertRole("agent");
  } catch {
    return null;
  }
}
const idOf = (form: FormData, k = "id"): number | null => {
  const v = form.get(k);
  if (typeof v !== "string" || !/^\d{1,15}$/.test(v)) return null;
  const n = Number(v);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
};
const assigneeOf = (form: FormData): { ok: true; value: number | null } | { ok: false } => {
  try {
    return { ok: true, value: parseAssignee(form.get("assignedTo")) };
  } catch {
    return { ok: false };
  }
};

export async function createBuyerAction(_: CrmFormState, form: FormData): Promise<CrmFormState> {
  const me = await staff();
  if (!me) return { ok: false, message: "Not authorised." };
  if (me.role === "agent") return { ok: false, message: "Only editors and admins can add buyers." };
  const parsed = parseBuyerForm(form);
  if (!parsed.ok) return { ok: false, fieldErrors: parsed.fieldErrors };
  const a = assigneeOf(form);
  if (!a.ok) return { ok: false, fieldErrors: { assignedTo: "Invalid assignee." } };
  let id: number;
  try {
    id = await createBuyer(me, parsed.data, a.value);
  } catch (e) {
    return { ok: false, message: crmErrorMessage(e) };
  }
  revalidatePath("/admin", "layout");
  redirect(`/admin/buyers/${id}`);
}

export async function updateBuyerAction(_: CrmFormState, form: FormData): Promise<CrmFormState> {
  const me = await staff();
  if (!me) return { ok: false, message: "Not authorised." };
  const id = idOf(form);
  if (!id) return { ok: false, message: "Invalid buyer." };
  const parsed = parseBuyerForm(form);
  if (!parsed.ok) return { ok: false, fieldErrors: parsed.fieldErrors };
  let assignee: number | null | undefined;
  if (me.role !== "agent" && form.has("assignedTo")) {
    const a = assigneeOf(form);
    if (!a.ok) return { ok: false, fieldErrors: { assignedTo: "Invalid assignee." } };
    assignee = a.value;
  }
  try {
    await updateBuyer(me, id, parsed.data, assignee);
  } catch (e) {
    return { ok: false, message: crmErrorMessage(e) };
  }
  revalidatePath("/admin", "layout");
  return { ok: true, message: "Buyer saved." };
}

export async function linkProjectAction(_: CrmFormState, form: FormData): Promise<CrmFormState> {
  const me = await staff();
  if (!me) return { ok: false, message: "Not authorised." };
  const id = idOf(form);
  if (!id) return { ok: false, message: "Invalid buyer." };
  const ref = String(form.get("project") ?? "").trim().slice(0, 300);
  if (!ref) return { ok: false, fieldErrors: { project: "Enter a project slug, link or MahaRERA number." } };
  try {
    const name = await linkBuyerProject(me, id, ref, String(form.get("relation") ?? "interested"));
    revalidatePath("/admin", "layout");
    return { ok: true, message: `Linked to ${name}.` };
  } catch (e) {
    return { ok: false, message: crmErrorMessage(e) };
  }
}

export async function archiveBuyerAction(_: CrmFormState, form: FormData): Promise<CrmFormState> {
  const me = await staff();
  if (!me) return { ok: false, message: "Not authorised." };
  const id = idOf(form);
  if (!id) return { ok: false, message: "Invalid buyer." };
  try {
    await archiveBuyer(me, id);
  } catch (e) {
    return { ok: false, message: crmErrorMessage(e) };
  }
  revalidatePath("/admin", "layout");
  redirect("/admin/buyers");
}
