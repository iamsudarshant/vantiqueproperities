"use server";

import { revalidatePath } from "next/cache";
import { assertRole } from "@/lib/authz";
import { pool } from "@/lib/db";
import { createLicensedProvider } from "@/lib/entities/registry";
import { RISK_LABEL } from "@/lib/entities/risk";
import { addCharge, applyRegistryResult, removeCharge, removeDirector, saveCorporateFields, upsertDirector, type SaveResult, type WriteMeta } from "@/lib/entities/store";
import { CORPORATE_FIELDS, FIELD_LABEL, validateCharge, validateCorporate, validateDirector, validateMeta, type CorporateField, type Errors } from "@/lib/entities/validate";

export type FormState = { ok?: boolean; message?: string; errors?: Errors };

const s = (form: FormData, k: string) => String(form.get(k) ?? "");

function idOf(form: FormData) {
  const id = Number(form.get("developerId"));
  if (!Number.isInteger(id) || id <= 0) throw new Error("Missing promoter id.");
  return id;
}

/** Guard + required source note / confidence + revalidation shared by every action. */
async function run(form: FormData, fn: (developerId: number, meta: WriteMeta) => Promise<SaveResult | FormState>, okMsg: string): Promise<FormState> {
  try {
    const user = await assertRole("editor");
    const developerId = idOf(form);
    const m = validateMeta(s(form, "sourceNote"), s(form, "confidence") || "0.9");
    if (!m.ok) return { ok: false, message: Object.values(m.errors)[0], errors: m.errors };
    const r = await fn(developerId, { ...m.value, method: "manual", userId: user.id, sourceCode: "admin_entry", sourceName: "Manual entry" });
    revalidatePath(`/admin/promoters/${developerId}`);
    if ("ok" in r) return r as FormState;
    const res = r as SaveResult;
    const parts = [res.changed.length ? okMsg : "No changes."];
    if (res.warnings.length) parts.push(res.warnings.join(" "));
    if (res.riskFlags.length) parts.push(`Risk flags: ${res.riskFlags.map((f) => RISK_LABEL[f]).join("; ")}.`);
    return { ok: true, message: parts.join(" ") };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : "Failed." };
  }
}

export async function saveRegistryAction(_: FormState, form: FormData): Promise<FormState> {
  const raw: Partial<Record<CorporateField, string>> = {};
  for (const f of CORPORATE_FIELDS) if (form.has(f)) raw[f] = s(form, f);
  const v = validateCorporate(raw);
  if (!v.ok) {
    return { ok: false, message: `Check ${Object.keys(v.errors).map((k) => FIELD_LABEL[k as CorporateField] ?? k).join(", ")}.`, errors: v.errors };
  }
  return run(form, (id, meta) => saveCorporateFields(pool(), id, v.value, meta), "Saved.");
}

export async function addDirectorAction(_: FormState, form: FormData): Promise<FormState> {
  const v = validateDirector({ din: s(form, "din"), name: s(form, "name"), designation: s(form, "designation"), appointedOn: s(form, "appointedOn"), ceasedOn: s(form, "ceasedOn") });
  if (!v.ok) return { ok: false, message: Object.values(v.errors)[0], errors: v.errors };
  return run(form, (id, meta) => upsertDirector(pool(), id, v.value, meta), "Director saved.");
}

export async function removeDirectorAction(_: FormState, form: FormData): Promise<FormState> {
  return run(form, (id, meta) => removeDirector(pool(), id, s(form, "din"), meta), "Director removed.");
}

export async function addChargeAction(_: FormState, form: FormData): Promise<FormState> {
  const v = validateCharge({ chargeId: s(form, "chargeId"), lender: s(form, "lender"), amount: s(form, "amount"), createdOn: s(form, "createdOn"), status: s(form, "status") });
  if (!v.ok) return { ok: false, message: Object.values(v.errors)[0], errors: v.errors };
  return run(form, (id, meta) => addCharge(pool(), id, v.value, meta), "Charge saved.");
}

export async function removeChargeAction(_: FormState, form: FormData): Promise<FormState> {
  return run(form, (id, meta) => removeCharge(pool(), id, Number(form.get("chargeRowId")), meta), "Charge removed.");
}

/** Licensed MCA provider lookup (only when MCA_PROVIDER_URL / MCA_PROVIDER_KEY are configured). */
export async function licensedLookupAction(_: FormState, form: FormData): Promise<FormState> {
  try {
    const user = await assertRole("editor");
    const developerId = idOf(form);
    const provider = createLicensedProvider();
    if (!provider.enabled()) return { ok: false, message: "No licensed MCA provider is configured (blocked_auth). Enter the data manually from a document." };
    const [[d]] = await pool().query<import("@/lib/pg-compat").RowDataPacket[]>("SELECT legal_name, cin_or_llpin FROM developers WHERE id = ?", [developerId]);
    if (!d) return { ok: false, message: "Promoter not found." };
    const result = await provider.lookup({ developerId, legalName: d.legal_name, cinOrLlpin: d.cin_or_llpin });
    const r = await applyRegistryResult(pool(), developerId, result, user.id);
    revalidatePath(`/admin/promoters/${developerId}`);
    return { ok: result.status === "done" || result.status === "partial", message: `Provider: ${result.status}. ${r.changed.length} value(s) changed. ${r.warnings.join(" ")}`.trim() };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : "Failed." };
  }
}
