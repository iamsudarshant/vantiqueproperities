import { z } from "zod";
import { normalizePhone } from "@/lib/enquiry-schema";

/** Site contacts (staff only). Pure validation, unit-tested. */
export const CONTACT_ROLES = [
  { code: "sales_manager", label: "Sales Manager" },
  { code: "resource_team", label: "Resource Team" },
  { code: "site_head", label: "Site Head" },
  { code: "crm", label: "CRM / Post-sales" },
  { code: "channel_partner", label: "Channel Partner Manager" },
  { code: "marketing", label: "Marketing" },
  { code: "reception", label: "Reception / Site office" },
  { code: "other", label: "Other" },
] as const;

export type ContactRole = (typeof CONTACT_ROLES)[number]["code"];
const ROLE_CODES = CONTACT_ROLES.map((r) => r.code) as [ContactRole, ...ContactRole[]];
export const contactRoleLabel = (r: string) => CONTACT_ROLES.find((x) => x.code === r)?.label ?? r;

const optPhone = (label: string) =>
  z.string().trim().max(30).transform((s, ctx) => {
    if (!s) return null;
    const p = normalizePhone(s);
    if (!p) {
      ctx.addIssue({ code: "custom", message: `${label}: enter a 10-digit mobile or a number with country code.` });
      return z.NEVER;
    }
    return p;
  });

export const contactSchema = z
  .object({
    role: z.enum(ROLE_CODES, { message: "Choose a role." }),
    name: z.string().trim().min(2, "Enter the contact's name.").max(160),
    designation: z.string().trim().max(160).transform((s) => s || null),
    phone: optPhone("Phone"),
    altPhone: optPhone("Alternate phone"),
    email: z.string().trim().max(254).transform((s, ctx) => {
      if (!s) return null;
      if (!z.email().safeParse(s).success) {
        ctx.addIssue({ code: "custom", message: "Enter a valid email address." });
        return z.NEVER;
      }
      return s.toLowerCase();
    }),
    notes: z.string().trim().max(500).transform((s) => s || null),
    isPrimary: z.boolean(),
  })
  .refine((c) => c.phone || c.email, { message: "Add a phone number or an email address.", path: ["phone"] });

export type ContactInput = z.infer<typeof contactSchema>;

/** FormData → schema input. */
export function contactFromForm(form: FormData) {
  const s = (k: string) => String(form.get(k) ?? "");
  return contactSchema.safeParse({
    role: s("role"), name: s("name"), designation: s("designation"), phone: s("phone"), altPhone: s("altPhone"),
    email: s("email"), notes: s("notes"), isPrimary: form.get("isPrimary") === "on",
  });
}

/** wa.me link for a normalised number (+91…), or null. */
export function whatsappHref(phone: string | null): string | null {
  return phone && /^\+\d{8,15}$/.test(phone) ? `https://wa.me/${phone.slice(1)}` : null;
}
