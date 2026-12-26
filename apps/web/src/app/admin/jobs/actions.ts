"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { assertRole } from "@/lib/authz";
import { JOB_KIND_KEYS, jobDef, type JobKind } from "@/lib/jobs/kinds";
import { startJob } from "@/lib/jobs/store";

export type JobActionResult = { ok: boolean; message: string; jobId?: number };

const inputSchema = z.object({
  kind: z.enum(JOB_KIND_KEYS as [JobKind, ...JobKind[]]),
  params: z.record(z.string().max(30), z.union([z.string().max(50), z.number().finite()])).optional(),
});

/** Start an allowlisted job. Only the kind (and validated params) come from the client; never a command. */
export async function startJobAction(kind: string, params?: Record<string, string | number>): Promise<JobActionResult> {
  try {
    const input = inputSchema.safeParse({ kind, params });
    if (!input.success) return { ok: false, message: "Unknown job." };
    const def = jobDef(input.data.kind);
    const user = await assertRole(def.role);
    const { id } = await startJob(input.data.kind, input.data.params, user.id);
    revalidatePath(def.page);
    revalidatePath("/admin/jobs");
    return { ok: true, message: `Started job #${id}. It runs in the background; this page shows its status.`, jobId: id };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : "Could not start the job." };
  }
}
