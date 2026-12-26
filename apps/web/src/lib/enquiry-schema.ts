import { z } from "zod";

export const ENQUIRY_TYPES = ["brochure", "price", "site_visit", "callback", "general"] as const;
export const BUDGET_BANDS = ["< ₹50 L", "₹50 L – 1 Cr", "₹1 – 2 Cr", "₹2 – 5 Cr", "₹5 Cr+"] as const;

/** Normalise Indian mobile numbers to +91XXXXXXXXXX; returns null if not a plausible number. */
export function normalizePhone(raw: string): string | null {
  const digits = raw.replace(/[^\d+]/g, "");
  const m = digits.match(/^(?:\+?91|0)?([6-9]\d{9})$/);
  if (m) return `+91${m[1]}`;
  const intl = digits.match(/^\+([1-9]\d{7,14})$/);
  return intl ? `+${intl[1]}` : null;
}

export const enquirySchema = z
  .object({
    projectSlug: z.string().regex(/^[a-z0-9-]{1,220}$/).optional().or(z.literal("").transform(() => undefined)),
    name: z.string().trim().min(2, "Please enter your name.").max(100),
    phone: z.string().trim().max(20).optional().transform((s, ctx) => {
      if (!s) return undefined;
      const n = normalizePhone(s);
      if (!n) ctx.addIssue({ code: "custom", message: "Enter a valid mobile number." });
      return n ?? undefined;
    }),
    email: z.string().trim().max(254).optional().transform((s, ctx) => {
      if (!s) return undefined;
      if (!z.email().safeParse(s).success) ctx.addIssue({ code: "custom", message: "Enter a valid email." });
      return s.toLowerCase();
    }),
    enquiryType: z.enum(ENQUIRY_TYPES).default("general"),
    budgetBand: z.enum(BUDGET_BANDS).optional().or(z.literal("").transform(() => undefined)),
    preferredTime: z.string().trim().max(80).optional(),
    message: z.string().trim().max(1000).optional(),
    consent: z.literal(true, { error: "Please agree to be contacted about this enquiry." }),
    website: z.string().max(0, "spam").optional(), // honeypot: must stay empty
    pageUrl: z.string().max(1000).optional(),
    utm: z.record(z.string(), z.string().max(200)).optional(),
  })
  .refine((v) => v.phone || v.email, { message: "Give a phone number or an email so we can reply.", path: ["phone"] });

export type EnquiryInput = z.infer<typeof enquirySchema>;
