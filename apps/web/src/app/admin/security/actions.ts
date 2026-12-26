"use server";

import { revalidatePath } from "next/cache";
import { assertRole } from "@/lib/authz";
import { hit } from "@/lib/rate-limit";
import { addIpRule, OFFENDER_ACTIONS, offenderAction, revokeIpRule, updateSettings, type OffenderAction } from "@/lib/security/admin";
import { SETTING_SPECS } from "@/lib/security/settings";
import { requestContext } from "@/lib/security/request";

export type SecurityFormState = { ok?: boolean; message?: string };

const DENIED: SecurityFormState = { ok: false, message: "Not authorised." };

async function admin() {
  try {
    return await assertRole("admin");
  } catch {
    return null;
  }
}

/** Admin changes are rare: 30 per minute per admin stops a runaway script without getting in anyone's way. */
function throttled(userId: number): SecurityFormState | null {
  const r = hit(`security-admin:${userId}`, 30, 60_000);
  return r.ok ? null : { ok: false, message: `Too many changes. Try again in ${r.retryAfterS} s.` };
}

export async function addRuleAction(_prev: SecurityFormState, form: FormData): Promise<SecurityFormState> {
  const me = await admin();
  if (!me) return DENIED;
  const t = throttled(me.id);
  if (t) return t;
  const { ip } = await requestContext();
  const kind = form.get("kind") === "allow" ? "allow" : "block";
  if (form.get("confirm") !== "1") return { ok: false, message: "Tick the confirmation box first." };
  const res = await addIpRule(
    me.id,
    { ipOrCidr: String(form.get("ip") ?? ""), kind, minutes: Number(form.get("minutes")), reason: String(form.get("reason") ?? "") },
    ip,
  );
  if (res.ok) revalidatePath("/admin/security");
  return res;
}

export async function revokeRuleAction(_prev: SecurityFormState, form: FormData): Promise<SecurityFormState> {
  const me = await admin();
  if (!me) return DENIED;
  const t = throttled(me.id);
  if (t) return t;
  const id = Number(form.get("id"));
  if (!Number.isInteger(id) || id <= 0) return { ok: false, message: "Invalid entry." };
  const { ip } = await requestContext();
  const res = await revokeIpRule(me.id, id, String(form.get("reason") ?? ""), ip);
  if (res.ok) revalidatePath("/admin/security");
  return res;
}

export async function saveSettingsAction(_prev: SecurityFormState, form: FormData): Promise<SecurityFormState> {
  const me = await admin();
  if (!me) return DENIED;
  const t = throttled(me.id);
  if (t) return t;
  const values: Record<string, unknown> = {};
  for (const s of SETTING_SPECS) {
    const v = form.get(s.key);
    if (v != null) values[s.key] = v;
  }
  // The auto-block switch is a checkbox: absent = 0 (log-only).
  values.auto_block_enabled = form.get("auto_block_enabled") === "1" ? "1" : "0";
  const { ip } = await requestContext();
  const res = await updateSettings(me.id, values, ip);
  if (res.ok) revalidatePath("/admin/security");
  return res;
}

/** "Blocked visitors": unblock now, block permanently, or allowlist one offender. Reason and confirmation required. */
export async function offenderActionAction(_prev: SecurityFormState, form: FormData): Promise<SecurityFormState> {
  const me = await admin();
  if (!me) return DENIED;
  const t = throttled(me.id);
  if (t) return t;
  const action = String(form.get("action") ?? "") as OffenderAction;
  if (!(OFFENDER_ACTIONS as readonly string[]).includes(action)) return { ok: false, message: "Choose an action." };
  if (form.get("confirm") !== "1") return { ok: false, message: "Tick the confirmation box first." };
  const { ip } = await requestContext();
  const res = await offenderAction(me.id, String(form.get("ip") ?? ""), action, String(form.get("reason") ?? ""), ip);
  if (res.ok) revalidatePath("/admin/security");
  return res;
}
