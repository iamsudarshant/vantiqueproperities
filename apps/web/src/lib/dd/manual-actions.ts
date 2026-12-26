"use server";

/**
 * Server actions for the team-only "Manual checks" panel (signed-in agents and above). Every action is authorised
 * (assertRole), validated with zod, audited (in lib/dd/manual-checks.ts) and followed by a risk recompute for the
 * registration, whose new verdict and reasons are returned to the panel.
 */
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { assertRole } from "@/lib/authz";
import { dateSchema } from "@/lib/admin-filters";
import {
  addFinding, COURT_SOURCES, loadReg, recomputeRisk, recordCharges, recordCourtSearch, reviewCase, reviewFinding,
} from "./manual-checks";

export type RiskSnapshot = Awaited<ReturnType<typeof recomputeRisk>>;
export type ManualActionResult = { ok: boolean; message: string; risk?: RiskSnapshot; errors?: Record<string, string> };

const reraSchema = z.string().trim().toUpperCase().regex(/^(P\d{11}|P[RMCP]\d{13})$/, "Not a MahaRERA registration number.");
const url = z.string().trim().max(1000).url("Enter a full URL (https://…).").refine((s) => /^https?:\/\//i.test(s), "Only http(s) links.");
const optUrl = z.union([z.literal(""), url]).optional().transform((v) => (v ? v : null));
const pastDate = dateSchema.refine((d) => d <= new Date(Date.now() + 5.5 * 3600_000 + 86_400_000).toISOString().slice(0, 10), "The date cannot be in the future.");
const text = (max: number) => z.string().trim().max(max);

const courtSchema = z.object({
  sources: z.array(z.enum(COURT_SOURCES)).min(1, "Pick at least one source searched."),
  searchedOn: pastDate,
  result: z.enum(["none", "found"]),
  cases: text(4000).default(""),
  sourceUrl: optUrl,
  sourceName: text(200).default(""),
  note: text(1000).optional().transform((v) => v || null),
}).superRefine((v, ctx) => {
  if (!v.sourceUrl && !v.sourceName) ctx.addIssue({ code: "custom", path: ["sourceName"], message: "Give the source URL or the source name." });
  if (v.result === "found" && !v.cases.trim()) ctx.addIssue({ code: "custom", path: ["cases"], message: "List the cases found, one per line." });
});

const chargesSchema = z.object({
  openCount: z.coerce.number().int("Whole number").min(0).max(500),
  cin: z.string().trim().toUpperCase().regex(/^([LU]\d{5}[A-Z]{2}\d{4}[A-Z]{3}\d{6}|[A-Z]{3}-\d{4})$/, "Enter a valid CIN (21 characters) or LLPIN (AAA-0000)."),
  checkedOn: pastDate,
  sourceName: text(200).min(2, "Name the source (e.g. MCA V3 portal, index of charges)."),
  sourceUrl: optUrl,
});

const findingSchema = z.object({
  findingType: z.enum(["court_case", "insolvency", "charge", "regulatory", "news", "other"]),
  nature: z.enum(["allegation", "pending", "established", "informational"]),
  severity: z.enum(["info", "low", "medium", "high", "critical"]),
  adverse: z.boolean(),
  title: text(400).min(5, "Give a short factual title."),
  detail: text(4000).optional().transform((v) => v || null),
  sourceUrl: url,
  sourceName: text(200).min(2, "Name the source."),
  foundOn: pastDate,
});

const reviewSchema = z.object({ id: z.number().int().positive(), decision: z.enum(["accepted", "rejected"]), note: text(1000).default("") })
  .refine((v) => v.decision === "accepted" || v.note.length > 0, { message: "Say why it is rejected.", path: ["note"] });

function issues(e: z.ZodError): Record<string, string> {
  const out: Record<string, string> = {};
  for (const i of e.issues) out[String(i.path[0] ?? "form")] ??= i.message;
  return out;
}

async function after(reraId: string, message: string): Promise<ManualActionResult> {
  const risk = await recomputeRisk(reraId);
  const reg = await loadReg(reraId);
  revalidatePath(`/admin/rera/${reraId}`);
  revalidatePath(`/admin/rera/${reraId}/checks`);
  if (reg.projectSlug) revalidatePath(`/projects/${reg.projectSlug}`);
  return { ok: true, message: `${message} Risk ${risk.stored ? `recomputed (v${risk.version})` : `unchanged (v${risk.version})`}.`, risk };
}

const fail = (e: unknown): ManualActionResult => ({ ok: false, message: e instanceof Error ? e.message : "Could not save." });

export async function recordCourtSearchAction(reraIdRaw: string, raw: unknown): Promise<ManualActionResult> {
  try {
    const user = await assertRole("agent");
    const reraId = reraSchema.parse(reraIdRaw);
    const p = courtSchema.safeParse(raw);
    if (!p.success) return { ok: false, message: "Check the highlighted fields.", errors: issues(p.error) };
    const sourceName = p.data.sourceName || new URL(p.data.sourceUrl!).hostname;
    await recordCourtSearch(reraId, { ...p.data, sourceName }, user.id);
    return await after(reraId, "Court-record search recorded.");
  } catch (e) {
    return fail(e);
  }
}

export async function recordChargesAction(reraIdRaw: string, raw: unknown): Promise<ManualActionResult> {
  try {
    const user = await assertRole("agent");
    const reraId = reraSchema.parse(reraIdRaw);
    const p = chargesSchema.safeParse(raw);
    if (!p.success) return { ok: false, message: "Check the highlighted fields.", errors: issues(p.error) };
    await recordCharges(reraId, p.data, user.id);
    return await after(reraId, `MCA charges recorded (${p.data.openCount} open).`);
  } catch (e) {
    return fail(e);
  }
}

export async function addFindingAction(reraIdRaw: string, raw: unknown): Promise<ManualActionResult> {
  try {
    const user = await assertRole("agent");
    const reraId = reraSchema.parse(reraIdRaw);
    const p = findingSchema.safeParse(raw);
    if (!p.success) return { ok: false, message: "Check the highlighted fields.", errors: issues(p.error) };
    await addFinding(reraId, p.data, user.id);
    return await after(reraId, "Finding added (pending review).");
  } catch (e) {
    return fail(e);
  }
}

export async function reviewFindingAction(reraIdRaw: string, raw: unknown): Promise<ManualActionResult> {
  try {
    const user = await assertRole("agent");
    const reraId = reraSchema.parse(reraIdRaw);
    const p = reviewSchema.safeParse(raw);
    if (!p.success) return { ok: false, message: p.error.issues[0]?.message ?? "Invalid review." };
    await reviewFinding(reraId, p.data.id, p.data.decision, p.data.note, user.id);
    return await after(reraId, `Finding ${p.data.decision}.`);
  } catch (e) {
    return fail(e);
  }
}

export async function reviewCaseAction(reraIdRaw: string, raw: unknown): Promise<ManualActionResult> {
  try {
    const user = await assertRole("agent");
    const reraId = reraSchema.parse(reraIdRaw);
    const p = reviewSchema.safeParse(raw);
    if (!p.success) return { ok: false, message: p.error.issues[0]?.message ?? "Invalid review." };
    await reviewCase(reraId, p.data.id, p.data.decision, p.data.note, user.id);
    return await after(reraId, `Record ${p.data.decision}.`);
  } catch (e) {
    return fail(e);
  }
}

export async function recomputeRiskAction(reraIdRaw: string): Promise<ManualActionResult> {
  try {
    const user = await assertRole("agent");
    const reraId = reraSchema.parse(reraIdRaw);
    const res = await after(reraId, "Risk recomputed on request.");
    const { audit } = await import("@/lib/sources/store");
    await audit(null, user.id, "dd.risk_recompute", "rera_registration", reraId, { version: res.risk?.version, stored: res.risk?.stored, verdict: res.risk?.verdict });
    return res;
  } catch (e) {
    return fail(e);
  }
}
