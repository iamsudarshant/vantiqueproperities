import "server-only";
import { addConfiguration, removeConfiguration, updateConfiguration, type ConfigInput } from "../admin-projects";
import { writeAudit } from "../audit";
import { addFollowUp } from "../crm/follow-ups";
import { createLead, logContact } from "../crm/leads";
import { CONTACT_METHODS, CONTACT_OUTCOMES } from "../crm/options";
import { CrmError } from "../crm/scope";
import { execute, query } from "../db";
import { BUDGET_BANDS, ENQUIRY_TYPES } from "../enquiry-schema";
import { CONFIG_TYPES, type StructuredConfig } from "../field/config-types";
import { addContact, deleteContact, updateContact } from "../field/contacts";
import { contactSchema } from "../field/contacts-schema";
import { parseDay, setPossession } from "../field/possession";
import { setManualLocation } from "../locations";
import { normalizePhone } from "../mpin";
import { z } from "zod";
import { manualLocationSchema } from "@/app/admin/locations/schemas";
import type { OfflineUser } from "./auth";

/**
 * Applies operations queued by the offline app (docs/OFFLINE_SYNC_API.md → POST /api/offline/sync), in order, with
 * the same library functions and permission checks as the web forms. Idempotent by opId (offline_ops). A reference
 * "op:<opId>" in an …Id field means the id returned by that earlier op (this batch or an earlier one).
 */

export const OP_TYPES = [
  "config.add", "config.update", "config.delete", "project.possession", "project.location",
  "contact.add", "contact.update", "contact.delete", "lead.create", "lead.contact", "followup.add",
] as const;
export type OpType = (typeof OP_TYPES)[number];
export type Op = { opId: string; type: string; at?: string; data: Record<string, unknown> };
export type OpResult = { opId: string; ok: true; id: number | null } | { opId: string; ok: false; error: string; retry: boolean };

export const MAX_OPS = 100;
const OP_ID = /^[A-Za-z0-9_-]{8,64}$/;

/** A user-facing validation problem: the app shows it and the op is not retried. */
export class OpError extends Error {}

const TRANSIENT = new Set(["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "PROTOCOL_CONNECTION_LOST", "ER_LOCK_DEADLOCK", "ER_LOCK_WAIT_TIMEOUT", "ER_CON_COUNT_ERROR"]);

/** retry=true only for infrastructure trouble; any validation, permission or not-found problem is final. Pure. */
export function isRetryable(e: unknown): boolean {
  const code = (e as { code?: unknown })?.code;
  return typeof code === "string" && TRANSIENT.has(code);
}

/* ------------------------------------------------------------------ field readers (pure) */

const str = (d: Record<string, unknown>, k: string, max = 2000) => (d[k] == null ? "" : String(d[k]).trim().slice(0, max));
const optNum = (d: Record<string, unknown>, k: string, label: string): number | null => {
  const v = d[k];
  if (v == null || v === "") return null;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new OpError(`${label}: numbers only.`);
  return n;
};
const optInt = (d: Record<string, unknown>, k: string, label: string): number | null => {
  const n = optNum(d, k, label);
  if (n != null && !Number.isSafeInteger(n)) throw new OpError(`${label}: whole numbers only.`);
  return n;
};
function posId(v: unknown, label: string): number {
  const n = Number(v);
  if (!Number.isSafeInteger(n) || n <= 0) throw new OpError(`Unknown ${label}.`);
  return n;
}

/** StructuredConfig from an op's data (same rules as the web form). Pure (exported for tests). */
export function structureFromOp(d: Record<string, unknown>): StructuredConfig {
  const t = str(d, "configType") || "standard";
  if (!(CONFIG_TYPES as readonly string[]).includes(t)) throw new OpError("Unknown configuration type.");
  const unit = str(d, "unitType", 20);
  const custom = str(d, "customLabel", 60);
  return {
    configType: t as StructuredConfig["configType"],
    unitType: unit && unit !== "CUSTOM" ? unit : null,
    convertedFrom: str(d, "convertedFrom", 20) || null,
    jodiUnits: Array.isArray(d.jodiUnits) ? d.jodiUnits.map(String).filter(Boolean).slice(0, 3) : [],
    customLabel: unit === "CUSTOM" || !unit ? custom || null : null,
  };
}

/** ConfigInput from an op's data. Prices are whole rupees. Pure (exported for tests). */
export function configFromOp(d: Record<string, unknown>, user: Pick<OfflineUser, "name">, at: string | undefined): ConfigInput {
  const structure = structureFromOp(d);
  const askingPrice = optInt(d, "askingPrice", "Builder asking price");
  const sellablePrice = optInt(d, "sellablePrice", "Sellable price");
  const when = at && !Number.isNaN(Date.parse(at)) ? new Date(at).toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10);
  return {
    label: structure.customLabel ?? "", structure,
    carpetMin: optNum(d, "carpetMin", "Carpet from"), carpetMax: optNum(d, "carpetMax", "Carpet to"),
    askingPrice, sellablePrice, unitsAvailable: optInt(d, "unitsAvailable", "Units available"),
    notes: str(d, "notes", 300) || null,
    sourceRef: `Offline app: ${user.name}, ${when}`.slice(0, 1000), confidence: "indicative",
  };
}

/** Walk-in buyer from a lead.create op: name plus a mobile number and/or email. Pure (exported for tests). */
export function buyerFromOp(d: Record<string, unknown>): { name: string; phone: string | null; email: string | null } {
  const name = str(d, "name", 100).replace(/\s+/g, " ");
  if (name.length < 2) throw new OpError("Enter the buyer's name.");
  const rawPhone = str(d, "phone", 20), rawEmail = str(d, "email", 254).toLowerCase();
  const phone = rawPhone ? normalizePhone(rawPhone) : null;
  if (rawPhone && !phone) throw new OpError("Enter a valid mobile number, e.g. 98765 43210.");
  if (rawEmail && !z.email().safeParse(rawEmail).success) throw new OpError("Enter a valid email, or leave it blank.");
  if (!phone && !rawEmail) throw new OpError("Add the buyer's mobile number or email.");
  return { name, phone, email: rawEmail || null };
}

function contactFromOp(d: Record<string, unknown>) {
  const r = contactSchema.safeParse({
    role: str(d, "role"), name: str(d, "name"), designation: str(d, "designation"), phone: str(d, "phone"), altPhone: str(d, "altPhone"),
    email: str(d, "email"), notes: str(d, "notes"), isPrimary: d.isPrimary === true,
  });
  if (!r.success) throw new OpError(r.error.issues[0]?.message ?? "Check the contact details.");
  return r.data;
}

/* ------------------------------------------------------------------ runner */

async function resolveRef(v: unknown, label: string): Promise<number> {
  if (typeof v === "string" && v.startsWith("op:")) {
    const ref = v.slice(3);
    const [r] = await query<{ ok: number; result_id: number | null }>("SELECT ok, result_id FROM offline_ops WHERE op_id = ?", [ref]);
    if (!r) throw new OpError(`The ${label} this change refers to has not been saved yet. Sync it first.`);
    if (!Number(r.ok) || r.result_id == null) throw new OpError(`The ${label} this change refers to could not be saved, so this change cannot be applied.`);
    return Number(r.result_id);
  }
  return posId(v, label);
}

async function projectExists(id: number): Promise<void> {
  const [p] = await query<{ id: number }>("SELECT id FROM projects WHERE id = ?", [id]);
  if (!p) throw new OpError("This project no longer exists.");
}

async function apply(user: OfflineUser, op: Op): Promise<number | null> {
  const d = op.data ?? {};
  const actor = { id: user.id, role: user.role };
  switch (op.type as OpType) {
    case "config.add": {
      const pid = posId(d.projectId, "project");
      await projectExists(pid);
      return await addConfiguration(pid, configFromOp(d, user, op.at), user.id);
    }
    case "config.update": {
      const cid = await resolveRef(d.configId, "configuration");
      const [c] = await query<{ project_id: number }>("SELECT project_id FROM project_configurations WHERE id = ?", [cid]);
      if (!c) throw new OpError("This configuration was deleted on the server.");
      await updateConfiguration(Number(c.project_id), cid, configFromOp(d, user, op.at), user.id);
      return cid;
    }
    case "config.delete": {
      const cid = await resolveRef(d.configId, "configuration");
      const [c] = await query<{ project_id: number }>("SELECT project_id FROM project_configurations WHERE id = ?", [cid]);
      if (c) await removeConfiguration(Number(c.project_id), cid, user.id); // already gone = nothing to do
      return cid;
    }
    case "project.possession": {
      const pid = posId(d.projectId, "project");
      await projectExists(pid);
      await setPossession(pid, parseDay(d.possessionDate, "Possession date"), parseDay(d.softPossessionDate, "Soft possession date"), user.id);
      return pid;
    }
    case "project.location": {
      const pid = posId(d.projectId, "project");
      const acc = Math.round(Number(d.accuracyM ?? 25));
      if (!Number.isFinite(acc) || acc < 1 || acc > 5000) throw new OpError("Accuracy must be 1–5000 m.");
      // Same validation as the web pin editor (Admin → Location), plus a Maharashtra-wide sanity box.
      const v = manualLocationSchema.safeParse({ projectId: pid, lat: Number(d.lat), lng: Number(d.lng), evidence: str(d, "evidence", 1000) || `Offline app pin by ${user.name} (±${acc} m)` });
      if (!v.success) throw new OpError(v.error.issues[0]?.message ?? "Invalid location.");
      if (v.data.lat < 15.5 || v.data.lat > 22.1 || v.data.lng < 72.5 || v.data.lng > 80.9) throw new OpError("The pin is outside Maharashtra. Check the GPS fix.");
      await projectExists(pid);
      await setManualLocation(pid, Number(v.data.lat.toFixed(6)), Number(v.data.lng.toFixed(6)), v.data.evidence, user.id, acc);
      return pid;
    }
    case "contact.add": {
      const pid = posId(d.projectId, "project");
      await projectExists(pid);
      return await addContact(pid, contactFromOp(d), user.id);
    }
    case "contact.update": {
      const cid = await resolveRef(d.contactId, "contact");
      const [c] = await query<{ project_id: number }>("SELECT project_id FROM project_contacts WHERE id = ?", [cid]);
      if (!c) throw new OpError("This contact was deleted on the server.");
      await updateContact(Number(c.project_id), cid, contactFromOp(d), user.id);
      return cid;
    }
    case "contact.delete": {
      const cid = await resolveRef(d.contactId, "contact");
      const [c] = await query<{ project_id: number }>("SELECT project_id FROM project_contacts WHERE id = ?", [cid]);
      if (c) await deleteContact(Number(c.project_id), cid, user.id);
      return cid;
    }
    case "lead.create": {
      const buyer = buyerFromOp(d);
      const budget = str(d, "budgetBand");
      if (budget && !(BUDGET_BANDS as readonly string[]).includes(budget)) throw new OpError("Unknown budget band.");
      const type = str(d, "enquiryType") || "site_visit";
      if (!(ENQUIRY_TYPES as readonly string[]).includes(type)) throw new OpError("Unknown enquiry type.");
      let projectRef: string | null = null;
      if (d.projectId != null && d.projectId !== "") {
        const [p] = await query<{ slug: string }>("SELECT slug FROM projects WHERE id = ?", [posId(d.projectId, "project")]);
        if (!p) throw new OpError("This project no longer exists.");
        projectRef = p.slug;
      }
      return await createLead(actor, {
        buyer, projectRef, enquiryType: type, source: "walk_in", priority: "normal",
        message: str(d, "notes", 2000) || null, budgetBand: budget || null, assignedTo: user.role === "agent" ? user.id : null,
      });
    }
    case "lead.contact": {
      const lid = await resolveRef(d.leadId, "lead");
      const method = str(d, "method"), outcome = str(d, "outcome");
      if (!(CONTACT_METHODS as readonly string[]).includes(method)) throw new OpError("Choose how you contacted the buyer.");
      if (!(CONTACT_OUTCOMES as readonly string[]).includes(outcome)) throw new OpError("Choose the outcome.");
      const when = str(d, "contactedAt");
      const t = Date.parse(when);
      if (Number.isNaN(t) || t > Date.now() + 10 * 60_000) throw new OpError("Contact time must be a valid time, not in the future.");
      await logContact(actor, lid, { contactedAt: new Date(Math.min(t, Date.now() - 1000)).toISOString().slice(0, 19).replace("T", " "), method, outcome, notes: str(d, "notes", 2000) || null });
      return lid;
    }
    case "followup.add": {
      const lid = await resolveRef(d.leadId, "lead");
      const t = Date.parse(str(d, "dueAt"));
      if (Number.isNaN(t)) throw new OpError("Choose when the follow-up is due.");
      return await addFollowUp(actor, lid, { dueAt: new Date(t).toISOString().slice(0, 19).replace("T", " "), type: str(d, "type") || "call", notes: str(d, "notes", 2000) || null });
    }
    default:
      throw new OpError(`Unknown change type “${String(op.type).slice(0, 40)}”. Update the app.`);
  }
}

/**
 * Applies `ops` in order. Stops at the first retryable failure (returning no results for later ops, so their order
 * is kept). Each result is stored by opId; a repeated opId returns the stored result without applying it again.
 */
export async function applyOps(user: OfflineUser, ops: Op[]): Promise<OpResult[]> {
  const results: OpResult[] = [];
  for (const op of ops) {
    if (!op || typeof op.opId !== "string" || !OP_ID.test(op.opId)) {
      results.push({ opId: String(op?.opId ?? ""), ok: false, error: "Invalid change id.", retry: false });
      continue;
    }
    const [prev] = await query<{ ok: number; result_id: number | null; error: string | null; user_id: number }>(
      "SELECT ok, result_id, error, user_id FROM offline_ops WHERE op_id = ?", [op.opId],
    );
    if (prev) {
      if (Number(prev.user_id) !== user.id) results.push({ opId: op.opId, ok: false, error: "Invalid change id.", retry: false });
      else results.push(Number(prev.ok) ? { opId: op.opId, ok: true, id: prev.result_id == null ? null : Number(prev.result_id) } : { opId: op.opId, ok: false, error: prev.error ?? "Failed.", retry: false });
      continue;
    }
    try {
      const id = await apply(user, op);
      await record(user, op, true, id, null);
      results.push({ opId: op.opId, ok: true, id });
    } catch (e) {
      if (isRetryable(e)) {
        results.push({ opId: op.opId, ok: false, error: "The server is busy. The change will be sent again.", retry: true });
        break;
      }
      const msg = e instanceof OpError || e instanceof CrmError || (e instanceof Error && !(e as { code?: string }).code)
        ? (e as Error).message.slice(0, 400)
        : "The server could not apply this change.";
      if (!(e instanceof OpError) && !(e instanceof CrmError)) console.error("[offline sync]", op.type, e);
      await record(user, op, false, null, msg);
      results.push({ opId: op.opId, ok: false, error: msg, retry: false });
    }
  }
  return results;
}

async function record(user: OfflineUser, op: Op, ok: boolean, id: number | null, error: string | null) {
  const at = op.at && !Number.isNaN(Date.parse(op.at)) ? new Date(op.at).toISOString().slice(0, 19).replace("T", " ") : null;
  await execute(
    "INSERT IGNORE INTO offline_ops (op_id, user_id, device_id, op_type, ok, result_id, error, client_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    [op.opId, user.id, user.deviceId, String(op.type).slice(0, 40), ok ? 1 : 0, id, error, at],
  );
  if (ok) await writeAudit(null, user.id, "offline.sync_op", "offline_op", op.opId, { after: { type: op.type, resultId: id, deviceTime: op.at ?? null } });
}
