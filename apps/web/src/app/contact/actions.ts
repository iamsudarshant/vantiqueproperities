"use server";

import { headers } from "next/headers";
import { getCurrentUser } from "@/lib/auth";
import { parseContact } from "@/lib/content/contact-schema";
import { createEnquiry } from "@/lib/enquiries";
import { clientIp, hit } from "@/lib/rate-limit";
import { ipKey } from "@/lib/security/ip";

export type ContactState = { ok?: boolean; id?: number; error?: string; fieldErrors?: Record<string, string>; values?: Record<string, string> };

const KEEP = ["name", "email", "phone", "subject", "message", "consent"] as const;

/**
 * Contact-us form → the existing enquiry flow, i.e. a CRM lead with source "contact_form" (stored in `enquiries` with a
 * subject, linked to a buyer, emailed to the sales inbox when
 * SMTP is configured; when it is not, the row is still stored and the visitor still sees success).
 */
export async function submitContact(_: ContactState, form: FormData): Promise<ContactState> {
  const ip = await clientIp();
  if (!hit(`contact:${ipKey(ip)}`, 5, 10 * 60_000).ok) return { error: "Too many messages from this connection. Please try again later." };
  const str = (k: string) => {
    const v = form.get(k);
    return typeof v === "string" ? v : undefined;
  };
  const r = parseContact({
    name: str("name") ?? "",
    email: str("email") ?? "",
    phone: str("phone") || undefined,
    subject: str("subject") ?? "",
    message: str("message") ?? "",
    consent: form.get("consent") === "on",
    website: str("website") || undefined,
  });
  if (!r.ok) {
    if (r.spam) return { ok: true }; // silently drop honeypot hits
    const values = Object.fromEntries(KEEP.map((k) => [k, String(form.get(k) ?? "").slice(0, 2000)]));
    return { error: "Please check the highlighted fields.", fieldErrors: r.fieldErrors, values };
  }
  const d = r.data;
  const user = await getCurrentUser().catch(() => null);
  try {
    const id = await createEnquiry(
      { name: d.name, email: d.email, phone: d.phone, subject: d.subject, message: d.message, enquiryType: "general", consent: true, pageUrl: "/contact" },
      { ip, userId: user?.id ?? null, referrer: (await headers()).get("referer"), leadSource: "contact_form" },
    );
    return { ok: true, id };
  } catch {
    return { error: "Sorry, your message could not be saved. Please try again in a few minutes." };
  }
}
