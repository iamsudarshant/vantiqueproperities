"use server";

import { revalidatePath } from "next/cache";
import { assertRole } from "@/lib/authz";
import { approveCandidate, bulkApprove, clearLocation, rejectCandidate, setManualLocation } from "@/lib/locations";
import { filterParams, parseFilters } from "@/lib/admin-filters";
import { bulkNumInputSchema, type BulkResult } from "@/lib/bulk/batch";
import { bulkFail, executeBulk } from "@/lib/bulk/server";
import { query } from "@/lib/db";
import { candidateWhere, LOC_FROM, LOC_SPEC } from "./filters";
import { bulkApproveSchema, clearLocationSchema, issueMessage, manualLocationSchema, reviewCandidateSchema } from "./schemas";

export type ActionResult = { ok: boolean; message?: string };

function fail(e: unknown): ActionResult {
  return { ok: false, message: e instanceof Error ? e.message : "Action failed." };
}

export async function reviewCandidateAction(candidateId: number, decision: "approve" | "reject"): Promise<ActionResult> {
  try {
    const user = await assertRole("editor");
    // Strict enum: anything other than exactly "approve"/"reject" is refused (it used to fall through to reject).
    const input = reviewCandidateSchema.safeParse({ candidateId, decision });
    if (!input.success) return { ok: false, message: "Invalid review decision." };
    if (input.data.decision === "approve") await approveCandidate(input.data.candidateId, user.id);
    else await rejectCandidate(input.data.candidateId, user.id);
    revalidatePath("/admin/locations");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function bulkApproveAction(minScore: number): Promise<ActionResult> {
  try {
    const user = await assertRole("admin");
    const input = bulkApproveSchema.safeParse({ minScore });
    if (!input.success) return { ok: false, message: "Bulk approval is limited to high-confidence candidates (score ≥ 0.85)." };
    const r = await bulkApprove(input.data.minScore, user.id);
    revalidatePath("/admin/locations");
    return { ok: true, message: `Approved ${r.approved}${r.skipped ? `, skipped ${r.skipped}` : ""}.` };
  } catch (e) {
    return fail(e);
  }
}

/** Manual pin (map click, drag, coordinates, address search or the device GPS). Agents and above (owner decision 2026-12-16). */
export async function setManualLocationAction(projectId: number, lat: number, lng: number, evidence: string, accuracyM?: number | null): Promise<ActionResult> {
  try {
    const user = await assertRole("agent");
    const input = manualLocationSchema.safeParse({ projectId, lat, lng, evidence });
    if (!input.success) return { ok: false, message: issueMessage(input.error) };
    const acc = accuracyM == null ? null : Math.round(Number(accuracyM));
    await setManualLocation(input.data.projectId, input.data.lat, input.data.lng, input.data.evidence, user.id, acc != null && acc >= 1 && acc <= 5000 ? acc : undefined);
    revalidatePath(`/admin/projects/${input.data.projectId}`);
    revalidatePath("/admin/locations");
    return { ok: true, message: "Location saved as verified." };
  } catch (e) {
    return fail(e);
  }
}

export async function clearLocationAction(projectId: number, reason: string): Promise<ActionResult> {
  try {
    const user = await assertRole("agent");
    const input = clearLocationSchema.safeParse({ projectId, reason });
    if (!input.success) return { ok: false, message: issueMessage(input.error) };
    await clearLocation(input.data.projectId, input.data.reason, user.id);
    revalidatePath(`/admin/projects/${input.data.projectId}`);
    return { ok: true, message: "Location cleared (now pending)." };
  } catch (e) {
    return fail(e);
  }
}

/* ---------- Bulk review (selected ids, or all matching the page's filters) ---------- */

export async function bulkCandidatesAction(raw: unknown): Promise<BulkResult> {
  try {
    const parsed = bulkNumInputSchema.safeParse(raw);
    if (!parsed.success || !["approve", "reject"].includes(parsed.data.decision)) return bulkFail(new Error("Invalid bulk request."));
    const input = parsed.data;
    // Selected rows: same role as the single action. "All matching": admin, as for the existing bulk approve.
    const user = await assertRole(input.mode === "all" ? "admin" : "editor");
    const approve = input.decision === "approve";
    const f = parseFilters(input.filter ?? {}, LOC_SPEC);
    const w = candidateWhere(f, { approveAll: approve });
    const res = await executeBulk<number>({
      input,
      actorId: user.id,
      entityType: "location_candidate",
      verb: approve ? "Approved" : "Rejected",
      each: (id) => (approve ? approveCandidate(id, user.id) : rejectCandidate(id, user.id)),
      fetchAfter: async (after, limit) =>
        (await query<{ id: number }>(`SELECT c.id FROM ${LOC_FROM} WHERE ${w.sql} AND c.id > ? ORDER BY c.id LIMIT ?`, [...w.params, after ?? 0, limit])).map((r) => Number(r.id)),
      countAfter: async (after) =>
        Number((await query<{ n: number }>(`SELECT COUNT(*) n FROM ${LOC_FROM} WHERE ${w.sql} AND c.id > ?`, [...w.params, after ?? 0]))[0]?.n ?? 0),
      filterApplied: { ...filterParams(f), approveRules: approve ? "location pending + single pending candidate" : undefined },
    });
    revalidatePath("/admin/locations");
    return res;
  } catch (e) {
    return bulkFail(e);
  }
}
