"use server";

/**
 * Server actions for Admin → Source files (no UI here). Guards: viewing/verification needs editor, pipeline runs
 * and applying to a project need admin (existing assertRole). Pipeline stages go through the admin job runner
 * (allowlisted kinds dd.*); every action is audited (job.start / dd.field_* / dd.apply).
 */
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { assertRole } from "@/lib/authz";
import { startJob } from "@/lib/jobs/store";
import { applyToProject, setFieldStatus } from "./review";
import type { MergeReport } from "./merge";

export type DdActionResult = { ok: boolean; message?: string; jobId?: number; report?: MergeReport };

const fail = (e: unknown): DdActionResult => ({ ok: false, message: e instanceof Error ? e.message : "Action failed." });
const PAGE = "/admin/source-files";

const fileIds = z.array(z.number().int().positive()).min(1).max(500);
const fieldInput = z.object({ fieldId: z.number().int().positive(), note: z.string().max(500).optional().nullable() });
const reraInput = z.string().trim().regex(/^(P\d{11}|P[RMCP]\d{13})$/i);

async function job(kind: string, params?: Record<string, unknown>): Promise<DdActionResult> {
  const user = await assertRole("admin");
  const { id } = await startJob(kind, params, user.id);
  revalidatePath(PAGE);
  return { ok: true, jobId: id, message: `Job #${id} started.` };
}

/** Rescan /projects (stage 1), idempotent. */
export async function rescanAction(): Promise<DdActionResult> {
  try {
    return await job("dd.discovery");
  } catch (e) {
    return fail(e);
  }
}

/** Reprocess files whose last run failed. */
export async function reprocessFailedAction(): Promise<DdActionResult> {
  try {
    return await job("dd.image_analysis", { mode: "failed" });
  } catch (e) {
    return fail(e);
  }
}

/** Reprocess the selected files (bulk bar). */
export async function reprocessSelectedAction(ids: number[]): Promise<DdActionResult> {
  try {
    const parsed = fileIds.safeParse(ids);
    if (!parsed.success) return { ok: false, message: "Select between 1 and 500 files." };
    return await job("dd.image_analysis", { files: parsed.data });
  } catch (e) {
    return fail(e);
  }
}

/** Run one pipeline stage (or dd.all). Only dd.* kinds are accepted here. */
export async function runStageAction(kind: string): Promise<DdActionResult> {
  try {
    if (typeof kind !== "string" || !/^dd\.[a-z_]+$/.test(kind)) return { ok: false, message: "Unknown stage." };
    return await job(kind);
  } catch (e) {
    return fail(e);
  }
}

export async function verifyFieldAction(fieldId: number, note?: string | null): Promise<DdActionResult> {
  try {
    const user = await assertRole("editor");
    const input = fieldInput.safeParse({ fieldId, note });
    if (!input.success) return { ok: false, message: "Invalid field." };
    await setFieldStatus(input.data.fieldId, "verified", user.id, input.data.note);
    revalidatePath(PAGE);
    return { ok: true, message: "Field verified." };
  } catch (e) {
    return fail(e);
  }
}

export async function rejectFieldAction(fieldId: number, note?: string | null): Promise<DdActionResult> {
  try {
    const user = await assertRole("editor");
    const input = fieldInput.safeParse({ fieldId, note });
    if (!input.success) return { ok: false, message: "Invalid field." };
    await setFieldStatus(input.data.fieldId, "rejected", user.id, input.data.note);
    revalidatePath(PAGE);
    return { ok: true, message: "Field rejected." };
  } catch (e) {
    return fail(e);
  }
}

/** Apply one registration's source-file values to its project (dryRun = preview diff only). */
export async function applyToProjectAction(reraId: string, dryRun = true): Promise<DdActionResult> {
  try {
    const user = await assertRole("admin");
    const id = reraInput.safeParse(reraId);
    if (!id.success) return { ok: false, message: "Not a MahaRERA registration number." };
    const { report, riskVersion } = await applyToProject(id.data.toUpperCase(), user.id, { dryRun: dryRun !== false });
    if (dryRun === false) revalidatePath(PAGE);
    return {
      ok: true, report,
      message: dryRun === false
        ? `Applied ${report.changes.length} change(s); ${report.conflicts.length} conflict(s) logged${riskVersion ? `; risk v${riskVersion}` : ""}.`
        : `Preview: ${report.changes.length} change(s), ${report.conflicts.length} conflict(s). Nothing written.`,
    };
  } catch (e) {
    return fail(e);
  }
}
