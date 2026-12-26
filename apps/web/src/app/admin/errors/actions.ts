"use server";

import { revalidatePath } from "next/cache";
import { assertRole } from "@/lib/authz";
import { writeAudit } from "@/lib/audit";
import { execute } from "@/lib/db";

export type ResolveState = { ok?: boolean; message?: string };

/** Marks an error group resolved; it reopens by itself if it happens again (lib/errors/track). */
export async function resolveError(_prev: ResolveState, form: FormData): Promise<ResolveState> {
  void _prev;
  let me;
  try {
    me = await assertRole("admin");
  } catch {
    return { ok: false, message: "Not authorised." };
  }
  const id = Number(form.get("id"));
  if (!Number.isInteger(id) || id <= 0) return { ok: false, message: "Unknown error group." };
  await execute("UPDATE app_errors SET resolved_at = utc_timestamp() WHERE id = ? AND resolved_at IS NULL", [id]);
  await writeAudit(null, me.id, "app_error.resolve", "app_error", id);
  revalidatePath("/admin/errors");
  return { ok: true, message: "Marked resolved" };
}
