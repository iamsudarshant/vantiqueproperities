/**
 * CRM option lists and IST time helpers. Pure (client- and server-safe); unit-tested in pipeline.test.ts.
 *
 * Times: the database stores UTC (see lib/db.ts). Staff enter and read times in India Standard Time (UTC+05:30,
 * no daylight saving), so form values are converted here and every displayed time says "IST".
 */

export const CONTACT_METHODS = ["call", "whatsapp", "email", "sms", "meeting", "other"] as const;
export const CONTACT_OUTCOMES = ["reached", "no_answer", "busy", "call_back", "interested", "not_interested", "wrong_number", "other"] as const;
export const FOLLOW_UP_TYPES = ["call", "whatsapp", "email", "meeting", "site_visit", "other"] as const;
export const FOLLOW_UP_STATUSES = ["pending", "done", "missed", "cancelled"] as const;
export const VISIT_STATUSES = ["scheduled", "completed", "rescheduled", "cancelled", "no_show"] as const;
export const OFFER_STATUSES = ["discussing", "offered", "countered", "accepted", "rejected", "withdrawn"] as const;
export const VERIFICATION_STATUSES = ["pending", "in_progress", "verified", "issues"] as const;
export const STEP_STATUSES = ["not_started", "in_progress", "done", "not_applicable"] as const;
export const DOC_STATUSES = ["required", "requested", "submitted", "verified", "rejected", "waived"] as const;
export const PURCHASE_PURPOSES = ["self_use", "investment", "both", "other"] as const;
export const FUNDING_PREFERENCES = ["home_loan", "self_funded", "mixed", "undecided"] as const;
export const PROPERTY_TYPES = ["1 BHK", "2 BHK", "3 BHK", "4+ BHK", "Villa / bungalow", "Plot", "Commercial", "Other"] as const;

/** Documents tracked for closing (status only: the files themselves and any ID numbers are never stored). */
export const CLOSING_DOCUMENTS = [
  "Identity and address proof (KYC)",
  "PAN card",
  "Booking form",
  "Booking payment receipt",
  "Home-loan sanction letter",
  "Agreement for sale",
  "Stamp duty and registration receipt",
  "Allotment letter",
] as const;

export const OPTION_LABEL: Record<string, string> = {
  call: "Call", whatsapp: "WhatsApp", email: "Email", sms: "SMS", meeting: "Meeting", other: "Other", site_visit: "Site visit",
  reached: "Reached", no_answer: "No answer", busy: "Busy", call_back: "Asked to call back", interested: "Interested",
  not_interested: "Not interested", wrong_number: "Wrong number",
  pending: "Pending", done: "Done", missed: "Missed", cancelled: "Cancelled",
  scheduled: "Scheduled", completed: "Completed", rescheduled: "Rescheduled", no_show: "No-show",
  discussing: "Discussing", offered: "Offer made", countered: "Counter-offer", accepted: "Accepted", rejected: "Rejected", withdrawn: "Withdrawn",
  in_progress: "In progress", verified: "Verified", issues: "Issues found", not_started: "Not started", not_applicable: "Not applicable",
  required: "Required", requested: "Requested", submitted: "Submitted", waived: "Waived",
  self_use: "Self use", investment: "Investment", both: "Self use and investment",
  home_loan: "Home loan", self_funded: "Self-funded", mixed: "Loan + own funds", undecided: "Undecided",
  low: "Low", normal: "Normal", high: "High", urgent: "Urgent",
};
export const optionLabel = (v: string | null | undefined) => (v ? OPTION_LABEL[v] ?? v.replace(/_/g, " ") : "—");

const IST_OFFSET_MS = 330 * 60_000;
const LOCAL_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/;

/** "2026-11-23T15:30" (a datetime-local value, read as IST) → "2026-11-23 10:00:00" (UTC, for MySQL). Null if invalid. */
export function istLocalToUtcSql(local: string | null | undefined): string | null {
  const m = typeof local === "string" ? local.trim().match(LOCAL_RE) : null;
  if (!m) return null;
  const [, y, mo, d, h, mi, s] = m;
  const ms = Date.UTC(+y, +mo - 1, +d, +h, +mi, s ? +s : 0);
  const check = new Date(ms);
  if (Number.isNaN(ms) || check.getUTCMonth() !== +mo - 1 || check.getUTCDate() !== +d || +h > 23 || +mi > 59) return null;
  return new Date(ms - IST_OFFSET_MS).toISOString().slice(0, 19).replace("T", " ");
}

/** "2026-11-23 10:00:00" (UTC) → "2026-11-23T15:30" (IST datetime-local value). */
export function utcSqlToIstLocal(utc: string | null | undefined): string {
  const t = parseUtc(utc);
  return t == null ? "" : new Date(t + IST_OFFSET_MS).toISOString().slice(0, 16);
}

/** Parses a MySQL UTC datetime string ("YYYY-MM-DD HH:MM:SS" or "YYYY-MM-DD") to epoch ms. */
export function parseUtc(utc: string | null | undefined): number | null {
  if (!utc) return null;
  const s = /^\d{4}-\d{2}-\d{2}$/.test(utc) ? `${utc}T00:00:00Z` : `${utc.replace(" ", "T")}${/Z|[+-]\d\d:?\d\d$/.test(utc) ? "" : "Z"}`;
  const t = Date.parse(s);
  return Number.isNaN(t) ? null : t;
}

const fmtDateTime = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" });
const fmtDate = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric" });

/** "23 Nov 2026, 3:30 pm IST" (or "—"). */
export function formatIst(utc: string | null | undefined): string {
  const t = parseUtc(utc);
  return t == null ? "—" : `${fmtDateTime.format(t)} IST`;
}
/** "23 Nov 2026" for a DATE column (calendar date, no time-zone shift) or a UTC datetime shown in IST. */
export function formatDay(value: string | null | undefined): string {
  if (!value) return "—";
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const [y, m, d] = value.split("-").map(Number);
    return new Intl.DateTimeFormat("en-IN", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" }).format(Date.UTC(y, m - 1, d));
  }
  const t = parseUtc(value);
  return t == null ? "—" : fmtDate.format(t);
}

/** Today's date in IST as YYYY-MM-DD. */
export function istToday(now: Date = new Date()): string {
  return new Date(now.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

/** UTC bounds [start, end) of the IST calendar day containing `now`, as MySQL datetime strings. */
export function istDayBoundsUtc(now: Date = new Date()): { start: string; end: string } {
  const day = istToday(now);
  const start = istLocalToUtcSql(`${day}T00:00`)!;
  const end = new Date(Date.parse(`${start.replace(" ", "T")}Z`) + 86_400_000).toISOString().slice(0, 19).replace("T", " ");
  return { start, end };
}

/** Whole rupees from a form value ("45,00,000", "4500000", "45 L", "1.2 Cr"). Null when empty/invalid. */
export function parseRupees(raw: unknown): number | null {
  if (typeof raw !== "string") return null;
  const s = raw.trim().toLowerCase().replace(/[₹,\s]/g, "").replace(/^rs\.?/, "");
  if (!s) return null;
  const m = s.match(/^(\d+(?:\.\d+)?)(l|lac|lakh|lakhs|cr|crore|crores)?$/);
  if (!m) return null;
  const n = Number(m[1]) * (m[2]?.startsWith("c") ? 1e7 : m[2] ? 1e5 : 1);
  if (!Number.isFinite(n) || n <= 0 || n > 1e12) return null;
  return Math.round(n);
}

/**
 * True when free text looks like it contains a PAN or Aadhaar number. Closing-document notes must never hold ID
 * numbers (plan section 3.2), so such notes are refused.
 */
export function looksLikeIdNumber(text: string | null | undefined): boolean {
  if (!text) return false;
  return /\b[A-Z]{5}\d{4}[A-Z]\b/i.test(text) || /\b\d{4}[\s-]?\d{4}[\s-]?\d{4}\b/.test(text);
}

/** True when the UTC datetime is before `now` (overdue checks). False when empty or invalid. */
export function isPastUtc(utc: string | null | undefined, now: number = Date.now()): boolean {
  const t = parseUtc(utc);
  return t != null && t < now;
}
