"use server";

import { redirect } from "next/navigation";
import { confirmMpinForEdit } from "@/lib/auth-mpin";
import { getCurrentUser } from "@/lib/auth";
import { safeAdminNext } from "@/lib/safe-next";

export type UnlockState = { error?: string; noMpin?: boolean };

export async function unlockAction(_prev: UnlockState, form: FormData): Promise<UnlockState> {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const r = await confirmMpinForEdit(user.id, String(form.get("mpin") ?? "").trim());
  if (!r.ok) return { error: r.error, noMpin: r.noMpin };
  redirect(safeAdminNext(form.get("next")));
}
