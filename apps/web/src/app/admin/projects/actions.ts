"use server";

import { invalidateAreaRank } from "@/lib/area-rank-db";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import {
  addConfiguration, addMediaFile, addVideoEmbed, attachRegistration, detachRegistration, removeConfiguration, removeMedia,
  setPublished, updateConfiguration, updateMediaRights, updateProjectField, type ConfigInput, type EditableField,
} from "@/lib/admin-projects";
import { projectReraIds, recomputeRiskAfterEdit } from "@/lib/project-edit/store";
import { assertRole } from "@/lib/authz";
import type { Role } from "@/lib/auth";
import { CONFIG_TYPES, type ConfigType, type StructuredConfig } from "@/lib/field/config-types";
import { parseRupees } from "@/lib/field/money";
import { RIGHTS, type Rights } from "@/lib/media";

export type FormState = { ok?: boolean; message?: string };

/**
 * Field edits (details, configurations, media) are open to agents and above (owner decision 2026-12-16); publishing and
 * registry grouping stay with editors. Every change is audited.
 */
async function run(projectId: number, fn: (userId: number) => Promise<unknown>, okMsg = "Saved.", risk = false, min: Role = "agent"): Promise<FormState> {
  try {
    const user = await assertRole(min);
    await fn(user.id);
    revalidatePath(`/admin/projects/${projectId}`);
    // Data edits recompute the project's risk assessment (a new version is stored only when its inputs changed).
    if (risk) await recomputeRiskAfterEdit(await projectReraIds(projectId)).catch(() => null);
    return { ok: true, message: okMsg };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : "Failed." };
  }
}

const num = (v: FormDataEntryValue | null) => {
  const s = String(v ?? "").replace(/[, ]/g, "").trim();
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : NaN;
};

export async function updateFieldAction(_: FormState, form: FormData): Promise<FormState> {
  const id = Number(form.get("projectId"));
  const field = String(form.get("field")) as EditableField;
  return run(id, async (uid) => {
    await updateProjectField(id, field, String(form.get("value") ?? ""), String(form.get("sourceNote") ?? ""), form.get("verified") === "on" ? "verified" : "indicative", uid);
    // The explore list's area rank reads the name and address: recompute it on the next list request.
    if (field === "name" || field === "address") await invalidateAreaRank(id).catch(() => {});
  }, "Saved.", true);
}

export async function publishAction(_: FormState, form: FormData): Promise<FormState> {
  const id = Number(form.get("projectId"));
  return run(id, (uid) => setPublished(id, form.get("publish") === "1", uid), "Saved.", false, "editor");
}


/** Structured configuration from the form (config_type + unit / converted-from / jodi units), or null for a free label. */
function structureOf(form: FormData): StructuredConfig | null {
  const t = String(form.get("configType") ?? "");
  if (!t) return null;
  if (!(CONFIG_TYPES as readonly string[]).includes(t)) throw new Error("Unknown configuration type.");
  const unit = String(form.get("unitType") ?? "").trim();
  const custom = String(form.get("customLabel") ?? "").trim();
  return {
    configType: t as ConfigType,
    unitType: unit && unit !== "CUSTOM" ? unit : null,
    convertedFrom: String(form.get("convertedFrom") ?? "").trim() || null,
    jodiUnits: form.getAll("jodiUnit").map(String).filter(Boolean),
    customLabel: unit === "CUSTOM" || !unit ? custom || null : null,
  };
}

function configInput(form: FormData): ConfigInput {
  const vals = { carpetMin: num(form.get("carpetMin")), carpetMax: num(form.get("carpetMax")) };
  if (Object.values(vals).some((v) => Number.isNaN(v))) throw new Error("Carpet area: numbers only, please.");
  const askingPrice = parseRupees(form.get("askingPrice"));
  const sellablePrice = parseRupees(form.get("sellablePrice"));
  if (Number.isNaN(askingPrice)) throw new Error("Builder asking price: enter rupees like 1,10,00,000 or 1.1 Cr.");
  if (Number.isNaN(sellablePrice)) throw new Error("Sellable price: enter rupees like 1,01,00,000 or 1.01 Cr.");
  const units = num(form.get("unitsAvailable"));
  if (Number.isNaN(units)) throw new Error("Units available: numbers only.");
  return {
    label: String(form.get("label") ?? ""), ...vals, askingPrice, sellablePrice, sourceRef: String(form.get("sourceRef") ?? ""), confidence: form.get("verified") === "on" ? "verified" : "indicative",
    structure: structureOf(form), unitsAvailable: units, notes: String(form.get("notes") ?? ""),
  };
}

export async function addConfigAction(_: FormState, form: FormData): Promise<FormState> {
  const id = Number(form.get("projectId"));
  return run(id, (uid) => addConfiguration(id, configInput(form), uid), "Saved.", true);
}

const configIdSchema = z.coerce.number().int().positive();

export async function editConfigAction(_: FormState, form: FormData): Promise<FormState> {
  const id = Number(form.get("projectId"));
  return run(id, async (uid) => {
    const configId = configIdSchema.safeParse(form.get("configId"));
    if (!configId.success) throw new Error("Unknown configuration.");
    await updateConfiguration(id, configId.data, configInput(form), uid);
  }, "Saved.", true);
}

export async function removeConfigAction(_: FormState, form: FormData): Promise<FormState> {
  const id = Number(form.get("projectId"));
  return run(id, (uid) => removeConfiguration(id, Number(form.get("configId")), uid), "Removed.", true);
}

const rightsSchema = z.enum(RIGHTS);

export async function addMediaAction(_: FormState, form: FormData): Promise<FormState> {
  const id = Number(form.get("projectId"));
  return run(id, async (uid) => {
    const meta = {
      rights: rightsSchema.parse(form.get("rights")) as Rights,
      rightsHolder: String(form.get("rightsHolder") ?? ""),
      attribution: String(form.get("attribution") ?? ""),
      evidenceUrl: String(form.get("evidenceUrl") ?? ""),
      role: form.get("role") === "floor_plan" ? "floor_plan" : "gallery",
    };
    const video = String(form.get("videoUrl") ?? "").trim();
    if (video) return addVideoEmbed(id, video, meta, uid);
    const file = form.get("file");
    if (!(file instanceof File) || file.size === 0) throw new Error("Choose a file or paste a YouTube link.");
    await addMediaFile(id, Buffer.from(await file.arrayBuffer()), meta, uid);
  }, "Media added.");
}

export async function mediaRightsAction(_: FormState, form: FormData): Promise<FormState> {
  const id = Number(form.get("projectId"));
  return run(id, (uid) =>
    updateMediaRights(Number(form.get("mediaId")), {
      rights: rightsSchema.parse(form.get("rights")) as Rights,
      rightsHolder: String(form.get("rightsHolder") ?? ""),
      attribution: String(form.get("attribution") ?? ""),
      evidenceUrl: String(form.get("evidenceUrl") ?? ""),
    }, uid),
  );
}

export async function removeMediaAction(_: FormState, form: FormData): Promise<FormState> {
  const id = Number(form.get("projectId"));
  return run(id, (uid) => removeMedia(id, Number(form.get("mediaId")), uid), "Removed.");
}

export async function groupAction(_: FormState, form: FormData): Promise<FormState> {
  const id = Number(form.get("projectId"));
  const rera = String(form.get("reraId") ?? "");
  return form.get("op") === "detach"
    ? run(id, (uid) => detachRegistration(id, rera, uid), "Registration detached.", true, "editor")
    : run(id, (uid) => attachRegistration(id, rera, uid), "Registration attached.", true, "editor");
}
