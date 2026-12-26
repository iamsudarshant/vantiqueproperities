/**
 * Agent D: validation for manual corporate-registry entry (admin/promoters). Pure.
 * Personal-data rule (spec rule 9): directors carry name, DIN, designation and dates only, and no free-text
 * field may contain an e-mail address or a phone number.
 */
import { CIN_RE, cleanId, DIN_RE, LLPIN_RE } from "./normalise";
import { toIsoDate } from "./registry";

export const CORPORATE_FIELDS = [
  "cin_or_llpin", "incorporation_date", "roc", "company_status", "authorised_capital", "paid_up_capital",
  "registered_address", "last_agm_date", "website",
] as const;
export type CorporateField = (typeof CORPORATE_FIELDS)[number];
export type CorporateValues = { [K in CorporateField]: string | number | null };

export const FIELD_LABEL: Record<CorporateField, string> = {
  cin_or_llpin: "CIN / LLPIN",
  incorporation_date: "Incorporation date",
  roc: "ROC",
  company_status: "Company status",
  authorised_capital: "Authorised capital (₹)",
  paid_up_capital: "Paid-up capital (₹)",
  registered_address: "Registered address",
  last_agm_date: "Last AGM date",
  website: "Website",
};

export const COMPANY_STATUSES = [
  "Active", "Strike Off", "Under Process of Striking Off", "Under Liquidation", "Liquidated", "Dissolved", "Amalgamated",
  "Dormant", "Converted to LLP", "Not available for e-filing",
] as const;

export const DESIGNATIONS = [
  "Director", "Managing Director", "Whole-time Director", "Additional Director", "Nominee Director", "Independent Director",
  "Designated Partner", "Partner", "Company Secretary", "CEO", "CFO",
] as const;

export type Errors = Record<string, string>;
export type Validated<T> = { ok: true; value: T } | { ok: false; errors: Errors };

const CONTACT = /[\w.+-]+@[\w-]+\.[\w.]+|(?:\+?91[\s-]?)?[6-9]\d{4}[\s-]?\d{5}\b|\b\d{3,5}[\s-]\d{6,8}\b/;
export const containsContactDetails = (s: string) => CONTACT.test(s);

const today = () => new Date().toISOString().slice(0, 10);

function date(v: string, label: string, errors: Errors, key: string): string | null {
  const s = v.trim();
  if (!s) return null;
  const d = /^\d{4}-\d{2}-\d{2}$/.test(s) ? toIsoDate(s) : null;
  if (!d) errors[key] = `${label}: use a valid date (YYYY-MM-DD).`;
  else if (d > today()) errors[key] = `${label} cannot be in the future.`;
  return d;
}

function rupees(v: string, label: string, errors: Errors, key: string): number | null {
  const s = v.replace(/[,\s₹]/g, "");
  if (!s) return null;
  if (!/^\d{1,15}$/.test(s)) {
    errors[key] = `${label}: whole rupees, digits only.`;
    return null;
  }
  return Number(s);
}

/** Parses a source note + confidence pair; both are required on every save. */
export function validateMeta(sourceNote: string, confidence: string): Validated<{ sourceNote: string; confidence: number }> {
  const errors: Errors = {};
  const note = sourceNote.trim();
  if (note.length < 5) errors.sourceNote = "Add a source note (document, URL or MCA master-data extract with its date).";
  else if (note.length > 1000) errors.sourceNote = "Source note is too long (max 1000 characters).";
  const c = Number(confidence);
  if (!confidence.trim() || !Number.isFinite(c) || c < 0 || c > 1) errors.confidence = "Confidence must be a number from 0 to 1.";
  return Object.keys(errors).length ? { ok: false, errors } : { ok: true, value: { sourceNote: note, confidence: Math.round(c * 100) / 100 } };
}

/**
 * Validates submitted corporate fields. Only keys present in `input` are returned; an empty string clears the field.
 */
export function validateCorporate(input: Partial<Record<CorporateField, string>>): Validated<Partial<CorporateValues>> {
  const errors: Errors = {};
  const out: Partial<CorporateValues> = {};
  for (const f of CORPORATE_FIELDS) {
    if (!(f in input)) continue;
    const raw = String(input[f] ?? "");
    const s = raw.trim();
    switch (f) {
      case "cin_or_llpin": {
        const v = cleanId(s);
        if (v && !CIN_RE.test(v) && !LLPIN_RE.test(v)) {
          errors[f] = "Enter a 21-character CIN (e.g. U70100MH2015PTC123456) or an LLPIN (e.g. AAB-1234).";
        }
        out[f] = v || null;
        break;
      }
      case "incorporation_date":
      case "last_agm_date":
        out[f] = date(s, FIELD_LABEL[f], errors, f);
        break;
      case "authorised_capital":
      case "paid_up_capital":
        out[f] = rupees(s, FIELD_LABEL[f], errors, f);
        break;
      case "roc":
        if (s.length > 80) errors[f] = "ROC is too long (max 80 characters).";
        out[f] = s || null;
        break;
      case "company_status":
        if (s.length > 80) errors[f] = "Status is too long (max 80 characters).";
        out[f] = s || null;
        break;
      case "registered_address":
        if (s.length > 600) errors[f] = "Address is too long (max 600 characters).";
        else if (containsContactDetails(s)) errors[f] = "Remove phone numbers and e-mail addresses; only the registered office address is stored.";
        out[f] = s.replace(/\s+/g, " ") || null;
        break;
      case "website":
        if (s && !/^https?:\/\/[^\s/$.?#].[^\s]*$/i.test(s)) errors[f] = "Enter a full URL starting with https://";
        else if (s.length > 500) errors[f] = "URL is too long.";
        out[f] = s || null;
        break;
    }
  }
  const a = out.authorised_capital, p = out.paid_up_capital;
  if (typeof a === "number" && typeof p === "number" && p > a) errors.paid_up_capital = "Paid-up capital cannot exceed authorised capital.";
  return Object.keys(errors).length ? { ok: false, errors } : { ok: true, value: out };
}

export type DirectorInput = { din: string; name: string; designation: string | null; appointedOn: string | null; ceasedOn: string | null };

export function validateDirector(input: { din: string; name: string; designation?: string; appointedOn?: string; ceasedOn?: string }): Validated<DirectorInput> {
  const errors: Errors = {};
  const din = input.din.replace(/\s+/g, "");
  if (!DIN_RE.test(din) || /^0+$/.test(din)) errors.din = "DIN must be exactly 8 digits.";
  const name = input.name.trim().replace(/\s+/g, " ");
  if (name.length < 2 || name.length > 200) errors.name = "Name must be 2–200 characters.";
  else if (/[\d@]/.test(name)) errors.name = "Name only: no digits, phone numbers or e-mail addresses.";
  const designation = (input.designation ?? "").trim() || null;
  if (designation && (designation.length > 120 || /[\d@]/.test(designation))) errors.designation = "Designation: up to 120 letters (e.g. Director).";
  const appointedOn = date(input.appointedOn ?? "", "Appointed on", errors, "appointedOn");
  const ceasedOn = date(input.ceasedOn ?? "", "Ceased on", errors, "ceasedOn");
  if (appointedOn && ceasedOn && ceasedOn < appointedOn) errors.ceasedOn = "Ceased on must be on or after the appointment date.";
  return Object.keys(errors).length ? { ok: false, errors } : { ok: true, value: { din, name, designation, appointedOn, ceasedOn } };
}

export type ChargeInput = { chargeId: string | null; lender: string; amount: number | null; createdOn: string | null; status: "open" | "satisfied" | "unknown" };

export function validateCharge(input: { chargeId?: string; lender: string; amount?: string; createdOn?: string; status?: string }): Validated<ChargeInput> {
  const errors: Errors = {};
  const lender = input.lender.trim().replace(/\s+/g, " ");
  if (lender.length < 2 || lender.length > 300) errors.lender = "Lender (charge holder) is required, up to 300 characters.";
  const chargeId = (input.chargeId ?? "").trim() || null;
  if (chargeId && !/^[\w/-]{1,60}$/.test(chargeId)) errors.chargeId = "Charge ID: letters, digits, / or - (max 60).";
  const amount = rupees(input.amount ?? "", "Amount", errors, "amount");
  const createdOn = date(input.createdOn ?? "", "Created on", errors, "createdOn");
  const status = (["open", "satisfied", "unknown"] as const).find((s) => s === input.status) ?? null;
  if (!status) errors.status = "Choose open, satisfied or unknown.";
  return Object.keys(errors).length ? { ok: false, errors } : { ok: true, value: { chargeId, lender, amount, createdOn, status: status! } };
}

/** field_provenance.confidence class from a 0–1 score. */
export const confidenceClass = (score: number) => (score >= 0.9 ? "verified" : "indicative");
