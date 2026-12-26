import { z } from "zod";
import { BUDGET_BANDS, normalizePhone } from "../enquiry-schema";

/**
 * "Request a consultation" (owner decision 2026-12-16): buyers have no accounts; they share their details and the
 * team calls back. Mobile number is required, email optional. Pure (shared by the action and tests).
 */
export const LOOKING_FOR = ["1 RK", "1 BHK", "1.5 BHK", "2 BHK", "2.5 BHK", "3 BHK", "4 BHK+", "Jodi / combined flat", "Shop / office", "Plot"] as const;
export const CALL_TIMES = ["Any time", "Morning (9–12)", "Afternoon (12–4)", "Evening (4–8)"] as const;

export const consultationSchema = z.object({
  name: z.string().trim().min(2, "Please enter your name.").max(100, "Name: 100 characters at most."),
  phone: z.string().trim().max(20).transform((s, ctx) => {
    const n = normalizePhone(s);
    if (!n) ctx.addIssue({ code: "custom", message: "Enter a valid mobile number, e.g. 98765 43210." });
    return n ?? "";
  }),
  email: z.string().trim().max(254).optional().transform((s, ctx) => {
    if (!s) return undefined;
    if (!z.email().safeParse(s).success) ctx.addIssue({ code: "custom", message: "Enter a valid email, or leave it blank." });
    return s.toLowerCase();
  }),
  lookingFor: z.array(z.enum(LOOKING_FOR)).max(LOOKING_FOR.length).default([]),
  area: z.string().trim().max(120).optional(),
  budgetBand: z.enum(BUDGET_BANDS).optional().or(z.literal("").transform(() => undefined)),
  callTime: z.enum(CALL_TIMES).default("Any time"),
  message: z.string().trim().max(1000, "Message: 1,000 characters at most.").optional(),
  projectSlug: z.string().regex(/^[a-z0-9-]{1,220}$/).optional().or(z.literal("").transform(() => undefined)),
  consent: z.literal(true, { error: "Please agree to be contacted." }),
  website: z.string().max(0, "spam").optional(),
});
export type ConsultationInput = z.infer<typeof consultationSchema>;

/** The lead message staff read: what the buyer is looking for, where, and their note. */
export function consultationMessage(d: Pick<ConsultationInput, "lookingFor" | "area" | "message">): string {
  return [
    d.lookingFor.length ? `Looking for: ${d.lookingFor.join(", ")}` : null,
    d.area ? `Preferred area: ${d.area}` : null,
    d.message || null,
  ].filter(Boolean).join("\n").slice(0, 1000);
}

export function parseConsultation(raw: Record<string, unknown>):
  | { ok: true; data: ConsultationInput }
  | { ok: false; spam: boolean; fieldErrors: Record<string, string> } {
  const r = consultationSchema.safeParse(raw);
  if (r.success) return { ok: true, data: r.data };
  const fieldErrors: Record<string, string> = {};
  for (const i of r.error.issues) {
    const k = String(i.path[0] ?? "form");
    fieldErrors[k] ??= i.message;
  }
  return { ok: false, spam: !!fieldErrors.website, fieldErrors };
}
