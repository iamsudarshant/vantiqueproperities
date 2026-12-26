"use server";

import { assertRole } from "@/lib/authz";
import { bulkFail } from "@/lib/bulk/server";
import { bulkNumInputSchema, type BulkResult } from "@/lib/bulk/batch";
import { reprocessSelectedAction } from "@/lib/dd/actions";
import { audit } from "@/lib/sources/store";

/**
 * Bulk bar for Admin → Source files: "Reprocess selected" queues ONE image-analysis job for the selected files
 * (≤ 500, see reprocessSelectedAction). "All matching" is not offered: reprocessing is always an explicit selection.
 */
export async function bulkReprocessAction(raw: unknown): Promise<BulkResult> {
  try {
    const parsed = bulkNumInputSchema.safeParse(raw);
    if (!parsed.success || parsed.data.decision !== "reprocess" || parsed.data.mode !== "ids") return bulkFail(new Error("Select the files to reprocess."));
    const user = await assertRole("admin");
    const ids = parsed.data.ids.slice(0, 500);
    const r = await reprocessSelectedAction(ids);
    await audit(null, user.id, "bulk.reprocess", "source_file", "bulk", { ids, ok: r.ok, jobId: r.jobId ?? null, message: r.message ?? null });
    if (!r.ok) return bulkFail(new Error(r.message ?? "Could not start the job."));
    const rest = parsed.data.ids.length - ids.length;
    return { ok: true, message: `${r.message ?? "Job started."} ${ids.length} file(s) queued.`, done: ids.length, failed: 0, remaining: rest, remainingIds: parsed.data.ids.slice(500) };
  } catch (e) {
    return bulkFail(e);
  }
}
