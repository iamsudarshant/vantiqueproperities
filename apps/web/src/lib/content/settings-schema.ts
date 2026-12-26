/**
 * Company / legal settings shown on the public content pages (About, Contact, Privacy, Terms, Careers, footer).
 * Pure (no DB): definitions, validation and the go-live checklist. Values are entered by the owner in
 * Admin → Site content → Settings; nothing here is a default fact about the company. A blank value is never shown publicly.
 */
import { z } from "zod";

export type SettingGroup = "company" | "contact" | "grievance" | "registration" | "legal" | "social";
export type SettingKind = "text" | "multiline" | "email" | "phone" | "url" | "date" | "months";

export type SettingDef = {
  key: string;
  label: string;
  group: SettingGroup;
  kind: SettingKind;
  /** Needed before go-live (shown in the admin checklist when blank). */
  required: boolean;
  hint?: string;
  max?: number;
};

export const SETTING_GROUP_LABEL: Record<SettingGroup, string> = {
  company: "Company",
  contact: "Contact details",
  grievance: "Grievance officer (DPDP Act 2023)",
  registration: "Registrations",
  legal: "Legal pages",
  social: "Social links",
};

export const SETTING_DEFS = [
  { key: "company_legal_name", label: "Legal entity name", group: "company", kind: "text", required: true, max: 200, hint: "As registered, e.g. the company or firm name on your incorporation / GST certificate." },
  { key: "registered_address", label: "Registered address", group: "company", kind: "multiline", required: true, max: 500 },
  { key: "company_cin", label: "CIN / LLPIN", group: "registration", kind: "text", required: false, max: 30, hint: "Only if the business is a company or LLP." },
  { key: "company_gstin", label: "GSTIN", group: "registration", kind: "text", required: false, max: 15 },
  { key: "maharera_agent_reg_no", label: "MahaRERA agent registration number", group: "registration", kind: "text", required: false, max: 40, hint: "Needed if Vantique Properties acts as a real-estate agent (MahaRERA requires the number on advertisements)." },
  { key: "contact_email", label: "Contact email", group: "contact", kind: "email", required: true, max: 254 },
  { key: "contact_phone", label: "Contact phone", group: "contact", kind: "phone", required: false, max: 20 },
  { key: "office_hours", label: "Office hours", group: "contact", kind: "text", required: false, max: 120, hint: "e.g. Monday to Saturday, 10am to 6pm" },
  { key: "careers_email", label: "Careers email", group: "contact", kind: "email", required: false, max: 254, hint: "Shown on the Careers page for CVs. Hidden when blank." },
  { key: "grievance_officer_name", label: "Grievance officer name", group: "grievance", kind: "text", required: true, max: 120 },
  { key: "grievance_officer_email", label: "Grievance officer email", group: "grievance", kind: "email", required: true, max: 254 },
  { key: "grievance_officer_phone", label: "Grievance officer phone", group: "grievance", kind: "phone", required: false, max: 20 },
  { key: "privacy_effective_date", label: "Privacy policy effective date", group: "legal", kind: "date", required: true, hint: "Set after your lawyer has reviewed the policy." },
  { key: "terms_effective_date", label: "Terms of use effective date", group: "legal", kind: "date", required: true, hint: "Set after your lawyer has reviewed the terms and disclaimer." },
  { key: "enquiry_retention_months", label: "Enquiry retention (months)", group: "legal", kind: "months", required: true, hint: "How long enquiry and contact messages are kept after the last contact. The site does not delete them automatically: the team must delete them (or ask for a purge job)." },
  { key: "legal_reviewed_on", label: "Legal text reviewed by lawyer on", group: "legal", kind: "date", required: true, hint: "Date your lawyer approved the Privacy policy, Terms of use and Disclaimer." },
  { key: "social_linkedin", label: "LinkedIn URL", group: "social", kind: "url", required: false, max: 300 },
  { key: "social_instagram", label: "Instagram URL", group: "social", kind: "url", required: false, max: 300 },
  { key: "social_facebook", label: "Facebook URL", group: "social", kind: "url", required: false, max: 300 },
  { key: "social_x", label: "X (Twitter) URL", group: "social", kind: "url", required: false, max: 300 },
  { key: "social_youtube", label: "YouTube URL", group: "social", kind: "url", required: false, max: 300 },
] as const satisfies readonly SettingDef[];

export type SettingKey = (typeof SETTING_DEFS)[number]["key"];
export type SiteSettings = Partial<Record<SettingKey, string>>;

export const SETTING_KEYS = SETTING_DEFS.map((d) => d.key) as SettingKey[];
const DEF_BY_KEY = new Map<string, SettingDef>(SETTING_DEFS.map((d) => [d.key, d]));
export const settingDef = (key: string): SettingDef | undefined => DEF_BY_KEY.get(key);

const SOCIAL_HOSTS: Record<string, string[]> = {
  social_linkedin: ["linkedin.com"],
  social_instagram: ["instagram.com"],
  social_facebook: ["facebook.com", "fb.com"],
  social_x: ["x.com", "twitter.com"],
  social_youtube: ["youtube.com", "youtu.be"],
};

/** Removes ASCII control characters except tab, line feed and carriage return. */
export function stripControl(s: string): string {
  let out = "";
  for (const ch of s) {
    const c = ch.charCodeAt(0);
    if ((c < 32 && c !== 9 && c !== 10 && c !== 13) || c === 127) continue;
    out += ch;
  }
  return out;
}

const hostMatches =(host: string, allowed: string[]) => allowed.some((a) => host === a || host.endsWith(`.${a}`));

/** Validates one value. Returns the normalised value ("" = clear), or an error message. */
export function validateSetting(key: string, raw: unknown): { ok: true; value: string } | { ok: false; error: string } {
  const def = DEF_BY_KEY.get(key);
  if (!def) return { ok: false, error: "Unknown setting." };
  if (raw != null && typeof raw !== "string") return { ok: false, error: "Invalid value." };
  // Collapse whitespace on one-line values; keep line breaks for multi-line ones. Strip control characters.
  let v = stripControl(raw ?? "");
  v = def.kind === "multiline" ? v.replace(/\r\n?/g, "\n").split("\n").map((l) => l.trim()).filter(Boolean).join("\n") : v.replace(/\s+/g, " ").trim();
  if (v === "") return { ok: true, value: "" };
  if (/[<>]/.test(v)) return { ok: false, error: "Remove the < and > characters." };
  if (def.max && v.length > def.max) return { ok: false, error: `Keep it under ${def.max} characters.` };
  switch (def.kind) {
    case "email":
      if (!z.email().safeParse(v).success) return { ok: false, error: "Enter a valid email address." };
      return { ok: true, value: v.toLowerCase() };
    case "phone": {
      const digits = v.replace(/[\s().-]/g, "");
      if (!/^\+?\d{8,15}$/.test(digits)) return { ok: false, error: "Enter a phone number with 8 to 15 digits (spaces allowed)." };
      return { ok: true, value: v };
    }
    case "url": {
      let u: URL;
      try {
        u = new URL(v);
      } catch {
        return { ok: false, error: "Enter a full https:// link." };
      }
      if (u.protocol !== "https:") return { ok: false, error: "Use an https:// link." };
      const allowed = SOCIAL_HOSTS[key];
      if (allowed && !hostMatches(u.hostname.toLowerCase(), allowed)) return { ok: false, error: `The link must be on ${allowed[0]}.` };
      return { ok: true, value: u.toString() };
    }
    case "date": {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return { ok: false, error: "Use a date (yyyy-mm-dd)." };
      const d = new Date(`${v}T00:00:00Z`);
      if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v) return { ok: false, error: "Enter a real date." };
      return { ok: true, value: v };
    }
    case "months": {
      if (!/^\d{1,3}$/.test(v) || Number(v) < 1 || Number(v) > 120) return { ok: false, error: "Enter a whole number of months between 1 and 120." };
      return { ok: true, value: String(Number(v)) };
    }
    default:
      if (key === "company_gstin" && !/^[0-9]{2}[A-Z0-9]{13}$/i.test(v)) return { ok: false, error: "A GSTIN has 15 characters, starting with two digits." };
      return { ok: true, value: key === "company_gstin" || key === "company_cin" || key === "maharera_agent_reg_no" ? v.toUpperCase() : v };
  }
}

/** Validates a whole form submission (only known keys). */
export function validateSettings(input: Record<string, unknown>): { ok: true; values: Record<SettingKey, string> } | { ok: false; errors: Partial<Record<SettingKey, string>> } {
  const values = {} as Record<SettingKey, string>;
  const errors: Partial<Record<SettingKey, string>> = {};
  for (const key of SETTING_KEYS) {
    const r = validateSetting(key, input[key]);
    if (r.ok) values[key] = r.value;
    else errors[key] = r.error;
  }
  return Object.keys(errors).length ? { ok: false, errors } : { ok: true, values };
}

export type ChecklistItem = { id: string; label: string; done: boolean; detail?: string; href?: string };

/**
 * Go-live checklist: required settings that are blank, plus environment checks. `env` carries only booleans
 * (never secrets). The lawyer review item is always listed, and is "done" only once a review date is recorded.
 */
export function goLiveChecklist(s: SiteSettings, env: { smtpConfigured: boolean; siteUrlIsPublic: boolean }): ChecklistItem[] {
  const items: ChecklistItem[] = SETTING_DEFS.filter((d) => d.required && d.key !== "legal_reviewed_on").map((d) => ({
    id: d.key,
    label: d.label,
    done: !!s[d.key]?.trim(),
    href: `/admin/content/settings#${d.key}`,
  }));
  items.push({
    id: "legal_review",
    label: "Lawyer review of the Privacy policy, Terms of use and Disclaimer",
    done: !!s.legal_reviewed_on,
    detail: "The legal pages were drafted from what the site does in code. They must be reviewed by your lawyer before go-live; then record the review date in Settings.",
    href: "/admin/content/settings#legal_reviewed_on",
  });
  items.push({
    id: "smtp",
    label: "Outgoing email (SMTP) configured",
    done: env.smtpConfigured,
    detail: "Without SMTP, enquiries and contact messages are stored in Admin → Enquiries but no notification email is sent, and email sign-in codes cannot be delivered.",
  });
  items.push({
    id: "site_url",
    label: "Public site address (NEXT_PUBLIC_SITE_URL) set to the live domain",
    done: env.siteUrlIsPublic,
    detail: "Used in the sitemap, RSS feed, canonical links and emails.",
  });
  return items;
}
