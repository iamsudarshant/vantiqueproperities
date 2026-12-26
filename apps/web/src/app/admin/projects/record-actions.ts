"use server";

/**
 * Server actions for the full record editor in Admin → Projects → [id] (owner request 2026-11-18). Every action:
 * editor role (assertRole), zod validation of the envelope and the typed values (lib/project-edit/specs), a single
 * audited transaction (lib/project-edit/store), then a risk recompute for the registration (engine rules unchanged).
 */
import { revalidatePath } from "next/cache";
import { invalidateAreaRank } from "@/lib/area-rank-db";
import { assertRole } from "@/lib/authz";
import {
  GROUPS, groupKeySchema, metaSchema, parseValues, rawFromForm, reviewSchema, rowIdSchema, rowKeySchema, ROWS, type FieldErrors,
} from "@/lib/project-edit/specs";
import { deleteRow, EditError, recomputeRiskAfterEdit, saveGroup, saveRow, setReviewStatus } from "@/lib/project-edit/store";

export type EditState = { ok?: boolean; message?: string; errors?: FieldErrors; at?: number };

function meta(form: FormData) {
  const m = metaSchema.safeParse({
    projectId: form.get("projectId"),
    reraId: form.get("reraId") ?? "",
    sourceNote: form.get("sourceNote") ?? "",
    verified: form.get("verified") === "on",
  });
  if (m.success) return { ok: true as const, data: m.data };
  const errors: FieldErrors = {};
  for (const i of m.error.issues) {
    const k = String(i.path[0] ?? "form");
    if (!errors[k]) errors[k] = i.message;
  }
  return { ok: false as const, errors };
}

function fail(e: unknown): EditState {
  if (e instanceof EditError) return { ok: false, message: e.message, errors: e.errors, at: Date.now() };
  if (e instanceof Error && e.message === "Not authorised") return { ok: false, message: "You need editor access to change project data.", at: Date.now() };
  console.error("[project-edit]", e);
  return { ok: false, message: "Could not save. Nothing was changed; please try again.", at: Date.now() };
}

async function after(projectId: number, reraId: string, nameOrAddress = false): Promise<string> {
  revalidatePath(`/admin/projects/${projectId}`);
  if (nameOrAddress) await invalidateAreaRank(projectId).catch(() => {});
  const r = await recomputeRiskAfterEdit([reraId]);
  return r.failed.length ? " The risk assessment could not be recomputed; run it again from Source files." : " Risk assessment updated.";
}

const invalid = (errors: FieldErrors): EditState => ({
  ok: false, errors, at: Date.now(),
  message: errors.projectId || errors.reraId ? "This form is out of date; reload the page." : "Check the highlighted fields.",
});

/** Save one scalar section (registration, MahaRERA details groups, promoter company). */
export async function saveGroupAction(_: EditState, form: FormData): Promise<EditState> {
  try {
    const user = await assertRole("editor");
    const key = groupKeySchema.safeParse(form.get("group"));
    if (!key.success) return { ok: false, message: "Unknown section.", at: Date.now() };
    const spec = GROUPS[key.data];
    const m = meta(form);
    const v = parseValues(spec.fields, rawFromForm(spec.fields, form), "refine" in spec ? spec.refine : undefined);
    if (!m.ok || !v.ok) return invalid({ ...(v.ok ? {} : v.errors), ...(m.ok ? {} : m.errors) });
    const { changes } = await saveGroup(key.data, { projectId: m.data.projectId, reraId: m.data.reraId }, v.values, m.data, user.id);
    if (!changes.length) return { ok: true, message: "No changes to save.", at: Date.now() };
    const tail = await after(m.data.projectId, m.data.reraId, key.data === "address" || key.data === "registration");
    return { ok: true, message: `Saved ${changes.length} change${changes.length === 1 ? "" : "s"}.${tail}`, at: Date.now() };
  } catch (e) {
    return fail(e);
  }
}

/** Add (no rowId) or edit (rowId) one row of a section. */
export async function saveRowAction(_: EditState, form: FormData): Promise<EditState> {
  try {
    const user = await assertRole("editor");
    const key = rowKeySchema.safeParse(form.get("rowKey"));
    if (!key.success) return { ok: false, message: "Unknown section.", at: Date.now() };
    const spec = ROWS[key.data];
    const rawId = form.get("rowId");
    const rowId = rawId ? rowIdSchema.safeParse(rawId) : null;
    if (rowId && !rowId.success) return { ok: false, message: "Unknown row.", at: Date.now() };
    const m = meta(form);
    const v = parseValues(spec.fields, rawFromForm(spec.fields, form), "refine" in spec ? spec.refine : undefined);
    if (!m.ok || !v.ok) return invalid({ ...(v.ok ? {} : v.errors), ...(m.ok ? {} : m.errors) });
    const r = await saveRow(key.data, { projectId: m.data.projectId, reraId: m.data.reraId }, rowId?.data ?? null, v.values, m.data, user.id);
    if (rowId && !r.changes.length) return { ok: true, message: "No changes to save.", at: Date.now() };
    const tail = await after(m.data.projectId, m.data.reraId);
    return { ok: true, message: `${rowId ? "Saved" : "Added"} ${spec.singular}.${tail}`, at: Date.now() };
  } catch (e) {
    return fail(e);
  }
}

/** Remove a row (after the confirm step in the form). Litigation rows are soft-deleted (rejected). */
export async function deleteRowAction(_: EditState, form: FormData): Promise<EditState> {
  try {
    const user = await assertRole("editor");
    const key = rowKeySchema.safeParse(form.get("rowKey"));
    const rowId = rowIdSchema.safeParse(form.get("rowId"));
    if (!key.success || !rowId.success) return { ok: false, message: "Unknown row.", at: Date.now() };
    if (form.get("confirmed") !== "yes") return { ok: false, message: "Confirm the removal first.", at: Date.now() };
    const m = meta(form);
    if (!m.ok) return invalid(m.errors);
    const r = await deleteRow(key.data, { projectId: m.data.projectId, reraId: m.data.reraId }, rowId.data, m.data, user.id);
    const tail = await after(m.data.projectId, m.data.reraId);
    return { ok: true, message: `${r.soft ? "Marked as removed (rejected)" : "Removed"}.${tail}`, at: Date.now() };
  } catch (e) {
    return fail(e);
  }
}

/** Change the review status of a case or research finding (pending / rejected stay hidden publicly). */
export async function reviewStatusAction(_: EditState, form: FormData): Promise<EditState> {
  try {
    const user = await assertRole("editor");
    const r = reviewSchema.safeParse({ kind: form.get("kind"), id: form.get("id"), status: form.get("status") });
    if (!r.success) return { ok: false, message: "Choose a review status.", errors: { status: "Choose a review status." }, at: Date.now() };
    const m = meta(form);
    if (!m.ok) return invalid(m.errors);
    const res = await setReviewStatus(r.data.kind, { projectId: m.data.projectId, reraId: m.data.reraId }, r.data.id, r.data.status, m.data, user.id);
    if (!res.changed) return { ok: true, message: "Status unchanged.", at: Date.now() };
    const tail = await after(m.data.projectId, m.data.reraId);
    return { ok: true, message: `Review status saved.${tail}`, at: Date.now() };
  } catch (e) {
    return fail(e);
  }
}
