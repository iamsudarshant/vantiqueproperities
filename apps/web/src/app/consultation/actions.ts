"use server";

import { headers } from "next/headers";
import { getCurrentUser } from "@/lib/auth";
import { consultationMessage, parseConsultation } from "@/lib/content/consultation-schema";
import { createEnquiry } from "@/lib/enquiries";
import { clientIp, hit } from "@/lib/rate-limit";
import { ipKey } from "@/lib/security/ip";

export type ConsultState = { ok?: boolean; id?: number; error?: string; fieldErrors?: Record<string, string>; values?: Record<string, string | string[]> };

/** Consultation request → a CRM lead (enquiry "callback", source website) and the sales-inbox email via the outbox. */
export async function submitConsultation(_: ConsultState, form: FormData): Promise<ConsultState> {
  const ip = await clientIp();
  if (!hit(`consult:${ipKey(ip)}`, 5, 10 * 60_000).ok) return { error: "Too many requests from this connection. Please try again later." };
  const str = (k: string) => {
    const v = form.get(k);
    return typeof v === "string" ? v : undefined;
  };
  const raw = {
    name: str("name") ?? "", phone: str("phone") ?? "", email: str("email") || undefined, lookingFor: form.getAll("lookingFor").map(String),
    area: str("area") || undefined, budgetBand: str("budgetBand") ?? "", callTime: str("callTime") || undefined, message: str("message") || undefined,
    projectSlug: str("projectSlug") ?? "", consent: form.get("consent") === "on", website: str("website") || undefined,
  };
  const r = parseConsultation(raw);
  if (!r.ok) {
    if (r.spam) return { ok: true };
    const values: Record<string, string | string[]> = {};
    for (const [k, v] of Object.entries(raw)) if (typeof v === "string" || Array.isArray(v)) values[k] = Array.isArray(v) ? v : v.slice(0, 1000);
    return { error: "Please check the highlighted fields.", fieldErrors: r.fieldErrors, values };
  }
  const d = r.data;
  const user = await getCurrentUser().catch(() => null);
  try {
    const id = await createEnquiry(
      {
        name: d.name, phone: d.phone, email: d.email, enquiryType: "callback", budgetBand: d.budgetBand, preferredTime: d.callTime,
        message: consultationMessage(d), projectSlug: d.projectSlug, consent: true, pageUrl: "/consultation",
      },
      { ip, userId: user?.id ?? null, referrer: (await headers()).get("referer"), leadSource: "website" },
    );
    return { ok: true, id };
  } catch {
    return { error: "Sorry, your request could not be saved. Please try again in a few minutes, or call us." };
  }
}
