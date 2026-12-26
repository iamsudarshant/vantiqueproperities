/**
 * Field-data vocabulary and validation, mirroring the web app (apps/web/src/lib/field/*, enquiry-schema, crm/options)
 * so an edit that passes here also passes on the server. Pure, unit-tested in tests/domain.test.ts.
 */
import { parseRupees } from "./format.ts";

/* ---------- roles ---------- */

export type StaffRole = "agent" | "editor" | "admin";
export const ROLE_LABEL: Record<string, string> = { agent: "Agent", editor: "Editor", admin: "Admin" };
/** Agents, editors and admins may edit project field data and create walk-in leads. */
export function canEdit(role: string | null | undefined): boolean {
  return role === "agent" || role === "editor" || role === "admin";
}
/** Editors and admins see every open lead; agents see their own. (The server decides; this is only for wording.) */
export function seesAllLeads(role: string | null | undefined): boolean {
  return role === "editor" || role === "admin";
}

/* ---------- configurations ---------- */

export const UNIT_TYPES = [
  { code: "STUDIO", label: "Studio", bedrooms: 0 },
  { code: "1RK", label: "1 RK", bedrooms: 0.5 },
  { code: "1BHK", label: "1 BHK", bedrooms: 1 },
  { code: "1.5BHK", label: "1.5 BHK", bedrooms: 1.5 },
  { code: "2BHK", label: "2 BHK", bedrooms: 2 },
  { code: "2.5BHK", label: "2.5 BHK", bedrooms: 2.5 },
  { code: "3BHK", label: "3 BHK", bedrooms: 3 },
  { code: "3.5BHK", label: "3.5 BHK", bedrooms: 3.5 },
  { code: "4BHK", label: "4 BHK", bedrooms: 4 },
  { code: "4.5BHK", label: "4.5 BHK", bedrooms: 4.5 },
  { code: "5BHK", label: "5 BHK", bedrooms: 5 },
  { code: "6BHK", label: "6 BHK", bedrooms: 6 },
  { code: "PENTHOUSE", label: "Penthouse", bedrooms: 7 },
  { code: "ROWHOUSE", label: "Row house / Villa", bedrooms: 8 },
  { code: "PLOT", label: "Plot", bedrooms: 9 },
  { code: "SHOP", label: "Shop", bedrooms: 10 },
  { code: "OFFICE", label: "Office", bedrooms: 11 },
  { code: "SHOWROOM", label: "Showroom", bedrooms: 12 },
] as const;

export const CONFIG_TYPES = ["standard", "converted", "jodi"] as const;
export type ConfigType = (typeof CONFIG_TYPES)[number];
export const CONFIG_TYPE_LABEL: Record<ConfigType, string> = { standard: "Standard", converted: "Converted", jodi: "Jodi (combined units)" };

const UNIT_BY_CODE = new Map<string, (typeof UNIT_TYPES)[number]>(UNIT_TYPES.map((u) => [u.code, u]));
/** Flat types (1 RK … 6 BHK, plus studio) that can be part of a jodi or a conversion. */
export const FLAT_CODES: readonly string[] = UNIT_TYPES.filter((u) => u.bedrooms <= 6).map((u) => u.code);
export const isUnitCode = (s: string) => UNIT_BY_CODE.has(s);
export const unitLabel = (code: string) => UNIT_BY_CODE.get(code)?.label ?? code;

/** The structured part of a configuration (what the label is generated from). */
export type ConfigShape = {
  configType: ConfigType;
  unitType: string | null;
  convertedFrom: string | null;
  jodiUnits: string[];
  customLabel: string | null;
};
/** The full record sent in config.add / config.update (without projectId / configId). */
export type ConfigFields = ConfigShape & {
  carpetMin: number | null;
  carpetMax: number | null;
  askingPrice: number | null;
  sellablePrice: number | null;
  unitsAvailable: number | null;
  notes: string | null;
};

export function sortUnits(units: string[]): string[] {
  return [...units].sort((a, b) => (UNIT_BY_CODE.get(a)?.bedrooms ?? 99) - (UNIT_BY_CODE.get(b)?.bedrooms ?? 99));
}

/** "2 BHK", "2 BHK (converted from 1.5 BHK)", "Jodi: 1 BHK + 2 BHK" — same rules as the web. */
export function configLabel(c: ConfigShape): string {
  let s: string;
  if (c.configType === "jodi") s = `Jodi: ${sortUnits(c.jodiUnits).map(unitLabel).join(" + ")}`;
  else if (!c.unitType) s = (c.customLabel ?? "").trim();
  else if (c.configType === "converted") s = c.convertedFrom ? `${unitLabel(c.unitType)} (converted from ${unitLabel(c.convertedFrom)})` : `${unitLabel(c.unitType)} (converted)`;
  else s = unitLabel(c.unitType);
  return s.slice(0, 60);
}

/** Checks the structure; returns an error message or null (same rules as apps/web validateConfig). */
export function validateShape(c: ConfigShape): string | null {
  if (c.configType === "jodi") {
    if (c.jodiUnits.length < 2 || c.jodiUnits.length > 3) return "A jodi combines 2 or 3 units: choose at least two.";
    if (c.jodiUnits.some((u) => !FLAT_CODES.includes(u))) return "Choose flat types (1 RK to 6 BHK) for a jodi.";
    return null;
  }
  if (!c.unitType) {
    if (c.configType === "standard" && c.customLabel && /^[\w .+/()&-]{2,60}$/.test(c.customLabel.trim())) return null;
    return c.configType === "standard" && c.customLabel ? "Custom label: 2–60 letters, digits, spaces or . + / ( ) & -" : "Choose a unit type.";
  }
  if (!isUnitCode(c.unitType)) return "Unknown unit type.";
  if (c.configType === "converted") {
    if (!FLAT_CODES.includes(c.unitType)) return "Only flats (1 RK to 6 BHK) can be converted units.";
    if (c.convertedFrom) {
      if (!FLAT_CODES.includes(c.convertedFrom)) return "Unknown original unit type.";
      if (c.convertedFrom === c.unitType) return "A converted unit must differ from its original type.";
    }
  }
  return null;
}

/** Raw form values for a configuration (strings as typed). */
export type ConfigForm = {
  configType: string; unitType: string; convertedFrom: string; jodiUnits: string[]; customLabel: string;
  carpetMin: string; carpetMax: string; askingPrice: string; sellablePrice: string; unitsAvailable: string; notes: string;
};

export type Checked<T> = { ok: true; value: T } | { ok: false; error: string; field?: string };

function optInt(raw: string, min: number, max: number): number | null | "bad" {
  const s = raw.replace(/[,\s]/g, "");
  if (!s) return null;
  if (!/^\d+$/.test(s)) return "bad";
  const v = Number(s);
  return v >= min && v <= max ? v : "bad";
}

/** Form → ConfigFields, with the server's validation rules. */
export function checkConfigForm(f: ConfigForm): Checked<ConfigFields> {
  const configType = (CONFIG_TYPES as readonly string[]).includes(f.configType) ? (f.configType as ConfigType) : null;
  if (!configType) return { ok: false, error: "Choose standard, converted or jodi.", field: "configType" };
  const custom = f.unitType === "CUSTOM";
  const shape: ConfigShape = {
    configType,
    unitType: configType === "jodi" || custom || !f.unitType ? null : f.unitType,
    convertedFrom: configType === "converted" && f.convertedFrom ? f.convertedFrom : null,
    jodiUnits: configType === "jodi" ? sortUnits(f.jodiUnits.filter(Boolean)) : [],
    customLabel: configType === "standard" && custom ? f.customLabel.trim() || null : null,
  };
  const shapeErr = validateShape(shape);
  if (shapeErr) return { ok: false, error: shapeErr, field: configType === "jodi" ? "jodi" : custom ? "customLabel" : "unitType" };
  const cMin = optInt(f.carpetMin, 1, 100_000);
  const cMax = optInt(f.carpetMax, 1, 100_000);
  if (cMin === "bad") return { ok: false, error: "Carpet area (min): whole sq ft between 1 and 1,00,000.", field: "carpetMin" };
  if (cMax === "bad") return { ok: false, error: "Carpet area (max): whole sq ft between 1 and 1,00,000.", field: "carpetMax" };
  if (cMin != null && cMax != null && cMax < cMin) return { ok: false, error: "Carpet max must be at least the min.", field: "carpetMax" };
  const ask = parseRupees(f.askingPrice);
  if (!ask.ok) return { ok: false, error: `Asking price: ${ask.reason}`, field: "askingPrice" };
  const sell = parseRupees(f.sellablePrice);
  if (!sell.ok) return { ok: false, error: `Sellable price: ${sell.reason}`, field: "sellablePrice" };
  if (sell.value != null && ask.value == null) return { ok: false, error: "A sellable price needs a builder asking price.", field: "askingPrice" };
  const units = optInt(f.unitsAvailable, 0, 100_000);
  if (units === "bad") return { ok: false, error: "Units available: a whole number.", field: "unitsAvailable" };
  const notes = f.notes.trim();
  if (notes.length > 500) return { ok: false, error: "Notes: at most 500 characters.", field: "notes" };
  return {
    ok: true,
    value: { ...shape, carpetMin: cMin, carpetMax: cMax, askingPrice: ask.value, sellablePrice: sell.value, unitsAvailable: units, notes: notes || null },
  };
}


/* ---------- contacts ---------- */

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
export const contactRoleLabel = (r: string) => CONTACT_ROLES.find((x) => x.code === r)?.label ?? r;

export type ContactFields = {
  role: string; name: string; designation: string | null; phone: string | null; altPhone: string | null;
  email: string | null; notes: string | null; isPrimary: boolean;
};

/** Normalise Indian mobile numbers to +91XXXXXXXXXX (same as the web); null if not plausible. */
export function normalizePhone(raw: string): string | null {
  const digits = raw.replace(/[^\d+]/g, "");
  const m = digits.match(/^(?:\+?91|0)?([6-9]\d{9})$/);
  if (m) return `+91${m[1]}`;
  const intl = digits.match(/^\+([1-9]\d{7,14})$/);
  return intl ? `+${intl[1]}` : null;
}
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function checkContactForm(f: Record<Exclude<keyof ContactFields, "isPrimary">, string> & { isPrimary: boolean | string }): Checked<ContactFields> {
  if (!CONTACT_ROLES.some((r) => r.code === f.role)) return { ok: false, error: "Choose a role.", field: "role" };
  const name = f.name.trim();
  if (name.length < 2 || name.length > 160) return { ok: false, error: "Enter the contact's name.", field: "name" };
  const phoneRaw = f.phone.trim();
  const phone = phoneRaw ? normalizePhone(phoneRaw) : null;
  if (phoneRaw && !phone) return { ok: false, error: "Phone: enter a 10-digit mobile or a number with country code.", field: "phone" };
  const altRaw = f.altPhone.trim();
  const altPhone = altRaw ? normalizePhone(altRaw) : null;
  if (altRaw && !altPhone) return { ok: false, error: "Alternate phone: enter a 10-digit mobile or a number with country code.", field: "altPhone" };
  const emailRaw = f.email.trim();
  if (emailRaw && (!EMAIL.test(emailRaw) || emailRaw.length > 254)) return { ok: false, error: "Enter a valid email address.", field: "email" };
  if (!phone && !emailRaw) return { ok: false, error: "Add a phone number or an email address.", field: "phone" };
  const notes = f.notes.trim();
  if (notes.length > 500) return { ok: false, error: "Notes: at most 500 characters.", field: "notes" };
  return {
    ok: true,
    value: {
      role: f.role, name, designation: f.designation.trim().slice(0, 160) || null, phone, altPhone,
      email: emailRaw ? emailRaw.toLowerCase() : null, notes: notes || null, isPrimary: f.isPrimary === true || f.isPrimary === "on" || f.isPrimary === "true",
    },
  };
}

/** wa.me link for a normalised number (+91…), or null. */
export function whatsappHref(phone: string | null): string | null {
  return phone && /^\+\d{8,15}$/.test(phone) ? `https://wa.me/${phone.slice(1)}` : null;
}

/* ---------- media ---------- */

export const PHOTO_ROLES = [
  { code: "gallery", label: "Photo" },
  { code: "elevation", label: "Building elevation" },
  { code: "amenity", label: "Amenity" },
  { code: "sample_flat", label: "Sample flat" },
  { code: "progress", label: "Construction progress" },
  { code: "view", label: "View from the flat" },
] as const;
export const VIDEO_ROLES = [
  { code: "video", label: "Video" },
  { code: "walkthrough", label: "Site / flat walkthrough" },
  { code: "progress_video", label: "Construction progress video" },
] as const;
export const DOC_ROLES = [
  { code: "floor_plan", label: "Floor plan" },
  { code: "unit_layout", label: "Flat layout / unit plan" },
  { code: "master_plan", label: "Master plan / site layout" },
  { code: "brochure", label: "Brochure" },
  { code: "price_sheet", label: "Price sheet / cost sheet" },
  { code: "payment_plan", label: "Payment plan" },
  { code: "specification", label: "Specifications" },
  { code: "approval", label: "Approval (CC / OC / NOC)" },
  { code: "location_map", label: "Location map" },
  { code: "legal", label: "Legal (agreement draft, title)" },
  { code: "other_doc", label: "Other document" },
] as const;
const ALL_MEDIA_ROLES = [...PHOTO_ROLES, ...VIDEO_ROLES, ...DOC_ROLES];
export const mediaRoleLabel = (r: string) => ALL_MEDIA_ROLES.find((x) => x.code === r)?.label ?? r.replace(/_/g, " ");
export const isMediaRole = (r: string) => ALL_MEDIA_ROLES.some((x) => x.code === r);

export type FileKind = "image" | "pdf" | "video" | null;
/** What a chosen file is, from its MIME type or name (the server sniffs the bytes again). */
export function fileKind(mime: string, name: string): FileKind {
  if (/^image\//.test(mime) || /\.(jpe?g|png|webp|heic|heif|avif)$/i.test(name)) return "image";
  if (mime === "application/pdf" || /\.pdf$/i.test(name)) return "pdf";
  if (/^video\//.test(mime) || /\.(mp4|mov|3gp|webm|mkv)$/i.test(name)) return "video";
  return null;
}
/** Same limits as the web (before compression). */
export const MAX_UPLOAD_BYTES: Record<Exclude<FileKind, null>, number> = { image: 40 * 1024 * 1024, pdf: 50 * 1024 * 1024, video: 1024 * 1024 * 1024 };
export function defaultRoleFor(kind: FileKind): string {
  return kind === "video" ? "video" : kind === "pdf" ? "brochure" : "gallery";
}
/** A role must match the file: photo roles for images, video roles for videos; documents may be PDFs or images (scans). */
export function roleFitsFile(role: string, kind: FileKind): boolean {
  if (kind === "video") return VIDEO_ROLES.some((r) => r.code === role);
  if (kind === "pdf") return DOC_ROLES.some((r) => r.code === role);
  if (kind === "image") return PHOTO_ROLES.some((r) => r.code === role) || DOC_ROLES.some((r) => r.code === role);
  return false;
}
export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 / 1024).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

/* ---------- leads ---------- */

/** Fallbacks until the server's /leads `options` have been cached once. */
export const DEFAULT_LEAD_OPTIONS = {
  contactMethods: ["call", "whatsapp", "email", "sms", "meeting", "other"],
  contactOutcomes: ["reached", "no_answer", "busy", "call_back", "interested", "not_interested", "wrong_number", "other"],
  followUpTypes: ["call", "whatsapp", "email", "meeting", "site_visit", "other"],
  budgetBands: ["< ₹50 L", "₹50 L – 1 Cr", "₹1 – 2 Cr", "₹2 – 5 Cr", "₹5 Cr+"],
  enquiryTypes: ["brochure", "price", "site_visit", "callback", "general"],
};
export type LeadOptions = typeof DEFAULT_LEAD_OPTIONS;
export const optionLabel = (v: string) => (v.startsWith("<") || v.includes("₹") ? v : (v.charAt(0).toUpperCase() + v.slice(1)).replace(/_/g, " "));

export type LeadFields = { name: string; phone: string; email: string | null; projectId: number | null; budgetBand: string | null; enquiryType: string; notes: string | null };

export function checkLeadForm(f: { name: string; phone: string; email: string; projectId: string; budgetBand: string; enquiryType: string; notes: string }, opts: LeadOptions = DEFAULT_LEAD_OPTIONS): Checked<LeadFields> {
  const name = f.name.trim();
  if (name.length < 2 || name.length > 200) return { ok: false, error: "Enter the buyer's name.", field: "name" };
  const phone = normalizePhone(f.phone);
  if (!phone) return { ok: false, error: "Enter a valid 10-digit mobile number.", field: "phone" };
  const email = f.email.trim();
  if (email && !EMAIL.test(email)) return { ok: false, error: "Enter a valid email address or leave it empty.", field: "email" };
  const projectId = f.projectId ? Number(f.projectId) : null;
  if (projectId != null && !(Number.isInteger(projectId) && projectId > 0)) return { ok: false, error: "Choose a project from the list.", field: "projectId" };
  if (f.budgetBand && !opts.budgetBands.includes(f.budgetBand)) return { ok: false, error: "Choose a budget band.", field: "budgetBand" };
  const enquiryType = f.enquiryType || "site_visit";
  if (!opts.enquiryTypes.includes(enquiryType)) return { ok: false, error: "Choose an enquiry type.", field: "enquiryType" };
  const notes = f.notes.trim();
  if (notes.length > 1000) return { ok: false, error: "Notes: at most 1000 characters.", field: "notes" };
  return { ok: true, value: { name, phone, email: email ? email.toLowerCase() : null, projectId, budgetBand: f.budgetBand || null, enquiryType, notes: notes || null } };
}
