/**
 * Builds the ops of the sync contract (docs/OFFLINE_SYNC_API.md, table of op types). Pure, unit-tested.
 * Every builder returns a NewItem ready for the queue: opId (uuid v4), type, device time, data, project.
 */
import type { ConfigFields, ContactFields, LeadFields } from "../core/domain.ts";
import type { ItemType, NewItem, Ref, UploadState } from "./types.ts";

export function uuid(): string {
  const c = globalThis.crypto;
  if (typeof c.randomUUID === "function") return c.randomUUID();
  const b = c.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export const isoNow = (t = Date.now()) => new Date(t).toISOString().replace(/\.\d{3}Z$/, "Z");

/** "op:<opId>" reference to the record an earlier op creates. */
export const opRef = (opId: string) => `op:${opId}`;
export const isOpRef = (v: unknown): v is string => typeof v === "string" && v.startsWith("op:");
export const refOpId = (v: string) => v.slice(3);

type Ctx = { userId: number | null; now?: number; opId?: string };

function item(type: ItemType, data: Record<string, unknown>, projectId: number | null, ctx: Ctx, upload?: UploadState): NewItem {
  return { opId: ctx.opId ?? uuid(), type, at: isoNow(ctx.now), data, userId: ctx.userId, projectId, ...(upload ? { upload } : {}) };
}

const configData = (f: ConfigFields) => ({
  configType: f.configType, unitType: f.unitType, convertedFrom: f.convertedFrom, jodiUnits: [...f.jodiUnits], customLabel: f.customLabel,
  carpetMin: f.carpetMin, carpetMax: f.carpetMax, askingPrice: f.askingPrice, sellablePrice: f.sellablePrice,
  unitsAvailable: f.unitsAvailable, notes: f.notes,
});
const contactData = (f: ContactFields) => ({
  role: f.role, name: f.name, designation: f.designation, phone: f.phone, altPhone: f.altPhone, email: f.email, notes: f.notes, isPrimary: f.isPrimary,
});

export const configAdd = (projectId: number, f: ConfigFields, ctx: Ctx) => item("config.add", { projectId, ...configData(f) }, projectId, ctx);
export const configUpdate = (projectId: number, configId: Ref, f: ConfigFields, ctx: Ctx) =>
  item("config.update", { configId, projectId, ...configData(f) }, projectId, ctx);
export const configDelete = (projectId: number, configId: Ref, ctx: Ctx) => item("config.delete", { projectId, configId }, projectId, ctx);

export const possession = (projectId: number, possessionDate: string | null, softPossessionDate: string | null, ctx: Ctx) =>
  item("project.possession", { projectId, possessionDate, softPossessionDate }, projectId, ctx);
export const location = (projectId: number, lat: number, lng: number, accuracyM: number, evidence: string, ctx: Ctx) =>
  item("project.location", { projectId, lat: Math.round(lat * 1e7) / 1e7, lng: Math.round(lng * 1e7) / 1e7, accuracyM, evidence: evidence.slice(0, 300) }, projectId, ctx);

export const contactAdd = (projectId: number, f: ContactFields, ctx: Ctx) => item("contact.add", { projectId, ...contactData(f) }, projectId, ctx);
export const contactUpdate = (projectId: number, contactId: Ref, f: ContactFields, ctx: Ctx) =>
  item("contact.update", { projectId, contactId, ...contactData(f) }, projectId, ctx);
export const contactDelete = (projectId: number, contactId: Ref, ctx: Ctx) => item("contact.delete", { projectId, contactId }, projectId, ctx);

export const leadCreate = (f: LeadFields, ctx: Ctx) =>
  item("lead.create", { name: f.name, phone: f.phone, email: f.email, projectId: f.projectId, budgetBand: f.budgetBand, enquiryType: f.enquiryType || "site_visit", notes: f.notes }, f.projectId, ctx);
export const leadContact = (leadId: Ref, contactedAt: string, method: string, outcome: string, notes: string | null, ctx: Ctx, projectId: number | null = null) =>
  item("lead.contact", { leadId, contactedAt, method, outcome, notes }, projectId, ctx);
export const followupAdd = (leadId: Ref, dueAt: string, type: string, notes: string | null, ctx: Ctx, projectId: number | null = null) =>
  item("followup.add", { leadId, dueAt, type, notes }, projectId, ctx);

/** A photo/video/document upload (rights default "owned": staff took the photo or got the file from the site). */
export function mediaUpload(projectId: number, role: string, title: string | null, file: { name: string; size: number; type: string }, ctx: Ctx): NewItem {
  const fileName = file.name.replace(/[\\/]/g, "_").slice(0, 200) || "upload";
  return item(
    "media.upload",
    { projectId, role, title, rights: "owned", rightsHolder: null, attribution: null, evidenceUrl: null, fileName, size: file.size },
    projectId, ctx,
    { fileName, size: file.size, mime: file.type || "application/octet-stream", uploadId: null, received: 0, chunkBytes: null },
  );
}

/** One-line description of a queued change, for the Sync problems list. */
export function describe(type: ItemType, data: Record<string, unknown>, projectName?: string | null): string {
  const p = projectName ? ` · ${projectName}` : "";
  const s = (k: string) => (data[k] == null ? "" : String(data[k]));
  switch (type) {
    case "config.add": return `New configuration${p}`;
    case "config.update": return `Configuration edit${p}`;
    case "config.delete": return `Configuration deleted${p}`;
    case "project.possession": return `Possession dates${p}`;
    case "project.location": return `Location pin${p}`;
    case "contact.add": return `New site contact ${s("name")}${p}`;
    case "contact.update": return `Site contact edit ${s("name")}${p}`;
    case "contact.delete": return `Site contact deleted${p}`;
    case "lead.create": return `New walk-in lead ${s("name")}`;
    case "lead.contact": return `Lead contact log (${s("method")})`;
    case "followup.add": return `Lead follow-up (${s("type")})`;
    case "media.upload": return `Upload ${s("fileName")}${p}`;
  }
}
