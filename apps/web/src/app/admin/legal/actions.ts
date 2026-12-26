"use server";

import { revalidatePath } from "next/cache";
import { assertRole } from "@/lib/authz";
import { addManualLegal, LEGAL_QUEUE_FROM, legalQueueWhere, reviewLegal } from "@/lib/legal/store";
import { filterParams, parseFilters } from "@/lib/admin-filters";
import { bulkNumInputSchema, type BulkResult } from "@/lib/bulk/batch";
import { bulkFail, executeBulk } from "@/lib/bulk/server";
import { query } from "@/lib/db";
import { legalFilter, legalSourceCodes, legalSpec } from "./filters";

export type LegalState = { ok?: boolean; message?: string };

const PATH = "/admin/legal";
const str = (form: FormData, k: string) => String(form.get(k) ?? "");
const fail = (e: unknown): LegalState => ({ ok: false, message: e instanceof Error ? e.message : "Action failed." });

/** Record a case looked up by hand on an official site (editor). Audit-logged in addManualLegal. */
export async function addManualLegalAction(_: LegalState, form: FormData): Promise<LegalState> {
  try {
    const user = await assertRole("editor");
    const { id } = await addManualLegal(
      {
        target: str(form, "target"),
        forum: str(form, "forum"),
        caseNo: str(form, "caseNo"),
        caseType: str(form, "caseType"),
        status: str(form, "status"),
        filingDate: str(form, "filingDate"),
        orderDate: str(form, "orderDate"),
        nextDate: str(form, "nextDate"),
        summary: str(form, "summary"),
        sourceUrl: str(form, "sourceUrl"),
      },
      user.id,
    );
    revalidatePath(PATH);
    return { ok: true, message: `Saved as record #${id}. It is public on the project and developer pages.` };
  } catch (e) {
    return fail(e);
  }
}

/** Approve or reject an automated name candidate (editor). Audit-logged in reviewLegal. */
export async function reviewLegalAction(_: LegalState, form: FormData): Promise<LegalState> {
  try {
    const user = await assertRole("editor");
    const id = Number(form.get("id"));
    if (!Number.isInteger(id) || id <= 0) throw new Error("Invalid request.");
    const decision = form.get("decision") === "approve" ? "accepted" : "rejected";
    await reviewLegal(id, decision, str(form, "note"), user.id);
    revalidatePath(PATH);
    return { ok: true, message: decision === "accepted" ? "Approved: the record is now public for this promoter." : "Rejected: it stays hidden." };
  } catch (e) {
    return fail(e);
  }
}

/* ---------- Bulk review (editor, like the single review). Rejections need a note, as for one record. ---------- */

export async function bulkLegalAction(raw: unknown): Promise<BulkResult> {
  try {
    const parsed = bulkNumInputSchema.safeParse(raw);
    if (!parsed.success || !["approve", "reject"].includes(parsed.data.decision)) return bulkFail(new Error("Invalid bulk request."));
    const input = parsed.data;
    const user = await assertRole("editor");
    const decision = input.decision === "approve" ? "accepted" : "rejected";
    const note = input.note ?? "";
    if (decision === "rejected" && !note.trim()) return bulkFail(new Error("Say why the matches are wrong (saved with each decision)."));
    const f = parseFilters(input.filter ?? {}, legalSpec(await legalSourceCodes()));
    const w = legalQueueWhere({ ...legalFilter(f), status: "pending" });
    const res = await executeBulk<number>({
      input,
      actorId: user.id,
      entityType: "litigation",
      verb: decision === "accepted" ? "Approved" : "Rejected",
      each: (id) => reviewLegal(id, decision, note, user.id),
      fetchAfter: async (after, limit) =>
        (await query<{ id: number }>(`SELECT l.id FROM ${LEGAL_QUEUE_FROM} WHERE ${w.sql} AND l.id > ? ORDER BY l.id LIMIT ?`, [...w.params, after ?? 0, limit])).map((r) => Number(r.id)),
      countAfter: async (after) => Number((await query<{ n: number }>(`SELECT COUNT(*) n FROM ${LEGAL_QUEUE_FROM} WHERE ${w.sql} AND l.id > ?`, [...w.params, after ?? 0]))[0]?.n ?? 0),
      filterApplied: filterParams(f),
    });
    revalidatePath(PATH);
    return res;
  } catch (e) {
    return bulkFail(e);
  }
}
