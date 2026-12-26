import { z } from "zod";
import { normalizePhone } from "../enquiry-schema";

/** Contact-us subjects (stored on the enquiry as its subject line). */
export const CONTACT_SUBJECTS = [
  "General question",
  "Report a data correction",
  "Property enquiry",
  "Partnership or media",
  "Privacy or data request",
  "Careers",
  "Other",
] as const;

/** Contact-us form. Email is required (we reply by email); phone is optional. */
export const contactSchema = z.object({
  name: z.string().trim().min(2, "Please enter your name.").max(100, "Keep your name under 100 characters."),
  email: z.string().trim().min(1, "Please enter your email.").max(254).transform((s, ctx) => {
    if (!z.email().safeParse(s).success) ctx.addIssue({ code: "custom", message: "Enter a valid email." });
    return s.toLowerCase();
  }),
  phone: z.string().trim().max(20).optional().transform((s, ctx) => {
    if (!s) return undefined;
    const n = normalizePhone(s);
    if (!n) ctx.addIssue({ code: "custom", message: "Enter a valid phone number, or leave it blank." });
    return n ?? undefined;
  }),
  subject: z.enum(CONTACT_SUBJECTS, { error: "Choose a subject." }),
  message: z.string().trim().min(10, "Please write a little more (at least 10 characters).").max(2000, "Keep the message under 2,000 characters."),
  consent: z.literal(true, { error: "Please agree so we can use your details to reply." }),
  website: z.string().max(0, "spam").optional(), // honeypot: must stay empty
});

export type ContactInput = z.infer<typeof contactSchema>;

/** Parses FormData-shaped input into field errors (first message per field) or data. */
export function parseContact(raw: Record<string, unknown>):
  | { ok: true; data: ContactInput }
  | { ok: false; spam: boolean; fieldErrors: Record<string, string> } {
  const r = contactSchema.safeParse(raw);
  if (r.success) return { ok: true, data: r.data };
  const fieldErrors: Record<string, string> = {};
  for (const i of r.error.issues) fieldErrors[String(i.path[0] ?? "form")] ??= i.message;
  return { ok: false, spam: !!fieldErrors.website, fieldErrors };
}
