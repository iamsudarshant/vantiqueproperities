"use server";

import { revalidatePath } from "next/cache";
import { changeOwnMpin, type ChangeResult } from "@/lib/auth-mpin";
import { getCurrentUser } from "@/lib/auth";
import { clientIpKey, hit } from "@/lib/rate-limit";

export type ChangeMpinState = Partial<ChangeResult>;

export async function changeMpinAction(_prev: ChangeMpinState, form: FormData): Promise<ChangeMpinState> {
  const user = await getCurrentUser();
  if (!user) return { ok: false, message: "Your session has expired. Sign in again." };
  const limit = hit(`mpin-change:${await clientIpKey()}`, 10, 15 * 60_000);
  if (!limit.ok) return { ok: false, field: "current", message: "Too many attempts. Please try again later." };
  const get = (k: string) => String(form.get(k) ?? "").trim();
  const res = await changeOwnMpin(user.id, get("current"), get("next"), get("confirm"));
  if (res.ok) revalidatePath("/account/security");
  return res;
}
