"use server";

import { revalidatePath } from "next/cache";
import { assertRole } from "@/lib/authz";
import { PENDING_LIT_FROM, pendingLitigationWhere, reviewLitigation } from "@/lib/sources/litigation";
import { CONFLICT_FROM, conflictSources, openConflictWhere, RESOLUTIONS, resolveConflict, type Resolution } from "@/lib/sources/review";
import { filterParams, parseFilters } from "@/lib/admin-filters";
import { bulkNumInputSchema, type BulkResult } from "@/lib/bulk/batch";
import { bulkFail, executeBulk } from "@/lib/bulk/server";
import { query } from "@/lib/db";
import { conflictFilter, litFilter, reviewSpec, tabOf } from "./filters";

export type ReviewState = { ok?: boolean; message?: string };

const PATH = "/admin/review";

function id(form: FormData, key: string): number {
  const n = Number(form.get(key));
  if (!Number.isInteger(n) || n <= 0) throw new Error("Invalid request.");
  return n;
}

export async function reviewLitigationAction(_: ReviewState, form: FormData): Promise<ReviewState> {
  try {
    const user = await assertRole("editor");
    const decision = form.get("decision") === "accept" ? "accepted" : "rejected";
    await reviewLitigation(id(form, "litigationId"), decision, String(form.get("note") ?? ""), user.id);
    revalidatePath(PATH);
    return { ok: true, message: decision === "accepted" ? "Match accepted." : "Match rejected." };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : "Action failed." };
  }
}

export async function resolveConflictAction(_: ReviewState, form: FormData): Promise<ReviewState> {
  try {
    const user = await assertRole("editor");
    const resolution = String(form.get("resolution") ?? "") as Resolution;
    if (!RESOLUTIONS.includes(resolution)) throw new Error("Choose a resolution.");
    await resolveConflict(id(form, "conflictId"), resolution, String(form.get("note") ?? ""), user.id);
    revalidatePath(PATH);
    return { ok: true, message: "Resolved." };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : "Action failed." };
  }
}

/* ---------- Bulk review (editor, like the single actions; notes required where the single action requires one) ---------- */

export async function bulkLitigationAction(raw: unknown): Promise<BulkResult> {
  try {
    const parsed = bulkNumInputSchema.safeParse(raw);
    if (!parsed.success || !["accept", "reject"].includes(parsed.data.decision)) return bulkFail(new Error("Invalid bulk request."));
    const input = parsed.data;
    const user = await assertRole("editor");
    const decision = input.decision === "accept" ? "accepted" : "rejected";
    const note = input.note ?? "";
    if (decision === "rejected" && !note.trim()) return bulkFail(new Error("Say why the matches are rejected (saved with each decision)."));
    const f = parseFilters(input.filter ?? {}, reviewSpec(await conflictSources()));
    const w = pendingLitigationWhere(litFilter(f));
    const res = await executeBulk<number>({
      input, actorId: user.id, entityType: "litigation", verb: decision === "accepted" ? "Accepted" : "Rejected",
      each: (id) => reviewLitigation(id, decision, note, user.id),
      fetchAfter: async (after, limit) =>
        (await query<{ id: number }>(`SELECT l.id FROM ${PENDING_LIT_FROM} WHERE ${w.sql} AND l.id > ? ORDER BY l.id LIMIT ?`, [...w.params, after ?? 0, limit])).map((r) => Number(r.id)),
      countAfter: async (after) => Number((await query<{ n: number }>(`SELECT COUNT(*) n FROM ${PENDING_LIT_FROM} WHERE ${w.sql} AND l.id > ?`, [...w.params, after ?? 0]))[0]?.n ?? 0),
      filterApplied: filterParams(f),
    });
    revalidatePath(PATH);
    return res;
  } catch (e) {
    return bulkFail(e);
  }
}

export async function bulkConflictsAction(raw: unknown): Promise<BulkResult> {
  try {
    const parsed = bulkNumInputSchema.safeParse(raw);
    if (!parsed.success || !(["maharera_wins", "dismissed"] as string[]).includes(parsed.data.decision)) return bulkFail(new Error("Invalid bulk request."));
    const input = parsed.data;
    const user = await assertRole("editor");
    const resolution = input.decision as Resolution;
    const note = input.note ?? "";
    if (resolution !== "maharera_wins" && !note.trim()) return bulkFail(new Error("Add a note explaining why MahaRERA does not win here."));
    const f = parseFilters(input.filter ?? {}, reviewSpec(await conflictSources()));
    const kind = tabOf(f) === "location" ? "location" : "other";
    const w = openConflictWhere(kind, conflictFilter(f));
    const res = await executeBulk<number>({
      input, actorId: user.id, entityType: "conflict_log", verb: "Resolved",
      each: (id) => resolveConflict(id, resolution, note, user.id),
      fetchAfter: async (after, limit) =>
        (await query<{ id: number }>(`SELECT c.id FROM ${CONFLICT_FROM} WHERE ${w.sql} AND c.id > ? ORDER BY c.id LIMIT ?`, [...w.params, after ?? 0, limit])).map((r) => Number(r.id)),
      countAfter: async (after) => Number((await query<{ n: number }>(`SELECT COUNT(*) n FROM ${CONFLICT_FROM} WHERE ${w.sql} AND c.id > ?`, [...w.params, after ?? 0]))[0]?.n ?? 0),
      filterApplied: { ...filterParams(f), kind },
    });
    revalidatePath(PATH);
    return res;
  } catch (e) {
    return bulkFail(e);
  }
}
