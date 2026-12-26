"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { accessItem, resetAccessRule, setAccessRule } from "@/lib/access";
import { assertRole } from "@/lib/authz";

/** Admin → Public access: set or clear one rule (global, or a per-project override). Admin only; audited in lib/access. */
export type AccessFormState = { ok?: boolean; message?: string };

const input = z.object({
  key: z.string().trim().min(1).max(100),
  scope: z.union([z.literal("global"), z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER)]),
  value: z.enum(["public", "locked", "reset"]),
  confirmed: z.string().optional(),
});

export async function accessRuleAction(_: AccessFormState, form: FormData): Promise<AccessFormState> {
  try {
    const user = await assertRole("admin");
    const parsed = input.safeParse({
      key: form.get("key"), scope: form.get("scope"), value: form.get("value"), confirmed: form.get("confirmed") ?? undefined,
    });
    if (!parsed.success) return { ok: false, message: "Choose an item and a setting." };
    const { key, scope, value } = parsed.data;
    const item = accessItem(key);
    if (!item) return { ok: false, message: "Unknown item." };
    if (!item.lockable) return { ok: false, message: "This item is fixed and cannot be changed." };
    // Unlocking a sensitive item needs the explicit confirmation step of the form.
    if (value === "public" && item.sensitive && parsed.data.confirmed !== "1") {
      return { ok: false, message: `Confirm that “${item.label}” may be shown to the public.` };
    }
    const projectId = scope === "global" ? null : scope;
    const changed = value === "reset"
      ? await resetAccessRule(user.id, projectId, key)
      : await setAccessRule(user.id, projectId, key, value === "public");
    revalidatePath("/admin/public-access");
    if (projectId != null) revalidatePath(`/admin/projects/${projectId}`);
    if (!changed) return { ok: true, message: "No change." };
    const what = value === "reset" ? (projectId == null ? "back to the default" : "inheriting the global setting") : value === "public" ? "public" : "locked";
    return { ok: true, message: `“${item.label}” is now ${what}.` };
  } catch (e) {
    return { ok: false, message: e instanceof Error && e.message !== "Not authorised" ? e.message : "Not authorised." };
  }
}
