"use server";

import { revalidatePath } from "next/cache";
import type { CrmFormState } from "@/components/crm/ActionForm";
import { assertRole } from "@/lib/authz";
import { markRead } from "@/lib/crm/notifications";

/** Marks the signed-in user's notifications read: one (`id`) or all. Never touches another user's rows. */
export async function markReadAction(_: CrmFormState, form: FormData): Promise<CrmFormState> {
  let me;
  try {
    me = await assertRole("agent");
  } catch {
    return { ok: false, message: "Not authorised." };
  }
  const raw = form.get("id");
  const id = typeof raw === "string" && /^\d{1,15}$/.test(raw) ? Number(raw) : null;
  const n = await markRead(me.id, id ? [id] : undefined);
  revalidatePath("/admin", "layout");
  return { ok: true, message: n ? `Marked ${n} as read.` : "Nothing to mark." };
}
