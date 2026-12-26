"use server";

import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getCurrentUser, hasRole } from "@/lib/auth";
import { execute, query } from "@/lib/db";
import { createEnquiry } from "@/lib/enquiries";
import { enquirySchema } from "@/lib/enquiry-schema";
import { clientIp, hit } from "@/lib/rate-limit";
import { ipKey } from "@/lib/security/ip";

export type EnquiryState = { ok?: boolean; id?: number; error?: string; fieldErrors?: Record<string, string>; values?: Record<string, string> };

// Fields echoed back after a validation error so the form can be re-filled (consent included, so a ticked box stays ticked).
const KEEP = ["name", "phone", "email", "enquiryType", "budgetBand", "preferredTime", "message", "consent"] as const;

/** Neutral refusal for staff (agent and above): the enquiry form is for buyers only (owner decision 2, contract C12). */
const STAFF_ENQUIRY_ERROR = "Enquiries are for buyers. Team accounts can't send this form; add the lead in the admin area instead.";

export async function submitEnquiry(_: EnquiryState, form: FormData): Promise<EnquiryState> {
  // Staff never create public enquiries (the page hides the form from them; this guards a replayed or scripted post).
  const user = await getCurrentUser().catch(() => null);
  if (hasRole(user, "agent")) return { error: STAFF_ENQUIRY_ERROR };
  const ip = await clientIp();
  if (!hit(`enquiry:${ipKey(ip)}`, 5, 10 * 60_000).ok) return { error: "Too many enquiries from this connection. Please try again later." };
  const utm: Record<string, string> = {};
  for (const k of ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content"]) {
    const v = form.get(k);
    if (typeof v === "string" && v) utm[k] = v.slice(0, 200);
  }
  const parsed = enquirySchema.safeParse({
    projectSlug: form.get("projectSlug") || undefined,
    name: form.get("name") ?? "",
    phone: form.get("phone") || undefined,
    email: form.get("email") || undefined,
    enquiryType: form.get("enquiryType") || "general",
    budgetBand: form.get("budgetBand") || undefined,
    preferredTime: form.get("preferredTime") || undefined,
    message: form.get("message") || undefined,
    consent: form.get("consent") === "on",
    website: form.get("website") || undefined,
    pageUrl: form.get("pageUrl") || undefined,
    utm: Object.keys(utm).length ? utm : undefined,
  });
  if (!parsed.success) {
    const fieldErrors: Record<string, string> = {};
    for (const i of parsed.error.issues) fieldErrors[String(i.path[0] ?? "form")] ??= i.message;
    if (fieldErrors.website) return { ok: true }; // silently drop honeypot hits
    // Return what the user typed so the form can be re-filled (React resets uncontrolled fields after an action).
    const values = Object.fromEntries(KEEP.map((k) => [k, String(form.get(k) ?? "").slice(0, 1000)]));
    return { error: "Please check the highlighted fields.", fieldErrors, values };
  }
  try {
    const id = await createEnquiry(parsed.data, { ip, userId: user?.id ?? null, referrer: (await headers()).get("referer") });
    return { ok: true, id };
  } catch (err) {
    // Keep the buyer on the form with what they typed instead of the route error boundary.
    console.error("[enquiry] createEnquiry failed", err);
    const values = Object.fromEntries(KEEP.map((k) => [k, String(form.get(k) ?? "").slice(0, 1000)]));
    return { error: "Sorry, your enquiry could not be saved. Please try again in a few minutes.", values };
  }
}

// Server-action arguments arrive from the client and can be any serialisable value (objects/arrays included). mysql2
// expands an object parameter into `key = value` SQL, so every non-FormData argument is validated before use.
const slugArg = z.string().trim().min(1).max(200);
const saveSearchArgs = z.object({ name: z.string().max(500), queryString: z.string().max(4000) });
const idArg = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);

export async function toggleSavedProject(slug: string): Promise<{ saved?: boolean; needLogin?: boolean }> {
  const user = await getCurrentUser();
  if (!user) return { needLogin: true };
  const s = slugArg.safeParse(slug);
  if (!s.success) return {};
  const [p] = await query<{ id: number }>("SELECT id FROM projects WHERE slug = ? AND is_published = 1", [s.data]);
  if (!p) return {};
  const res = await execute("DELETE FROM saved_projects WHERE user_id = ? AND project_id = ?", [user.id, p.id]);
  if (res.affectedRows === 0) await execute("INSERT INTO saved_projects (user_id, project_id) VALUES (?, ?)", [user.id, p.id]);
  revalidatePath("/account");
  return { saved: res.affectedRows === 0 };
}

export async function saveSearch(name: string, queryString: string): Promise<{ ok?: boolean; needLogin?: boolean; error?: string }> {
  const user = await getCurrentUser();
  if (!user) return { needLogin: true };
  const args = saveSearchArgs.safeParse({ name, queryString });
  if (!args.success) return { error: "Invalid search." };
  const n = args.data.name.trim().slice(0, 120);
  if (n.length < 2) return { error: "Give the search a name." };
  const qs = args.data.queryString.replace(/^\?/, "").slice(0, 1000);
  if (/[<>"']/.test(qs)) return { error: "Invalid search." };
  const [[c]] = [await query<{ n: number }>("SELECT COUNT(*) n FROM saved_searches WHERE user_id = ?", [user.id])];
  if (Number(c.n) >= 50) return { error: "You can keep up to 50 saved searches." };
  await execute("INSERT INTO saved_searches (user_id, name, filters_json) VALUES (?, ?, ?)", [user.id, n, JSON.stringify({ qs })]);
  revalidatePath("/account");
  return { ok: true };
}

export async function deleteSavedSearch(id: number): Promise<void> {
  const user = await getCurrentUser();
  if (!user) return;
  const n = idArg.safeParse(id);
  if (!n.success) return;
  await execute("DELETE FROM saved_searches WHERE id = ? AND user_id = ?", [n.data, user.id]);
  revalidatePath("/account");
}
