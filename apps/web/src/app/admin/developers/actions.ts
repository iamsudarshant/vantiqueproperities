"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { decodeImage } from "@/lib/assets/decode";
import { dhash } from "@/lib/assets/phash";
import { storeAsset } from "@/lib/assets/store";
import { assertRole } from "@/lib/authz";
import { clearDirectoryCache } from "@/lib/developer-directory";
import {
  changeMembers, createBrand, dismissMappingSuggestions, findProjectRef, linkPromoters, removeProjectOverride, setBrandLogo, setProjectOverride, updateBrand,
} from "@/lib/entities/developer-mapping-db";

export type MapState = { ok?: boolean; message?: string };

const MAX_LOGO_BYTES = 2 * 1024 * 1024;
const id = z.coerce.number().int().positive();
const ids = z.array(id).max(500);
const website = z
  .string()
  .trim()
  .max(500)
  .transform((s) => (s ? (/^https?:\/\//i.test(s) ? s : `https://${s}`) : null))
  .refine((s) => s == null || /^https?:\/\/[^\s/$.?#].[^\s]*$/i.test(s), "Enter a valid website (e.g. https://example.com).");
const brandSchema = z.object({ name: z.string().trim().min(2, "Developer name is required (2+ characters).").max(200), website });
const linkSchema = z.object({
  groupId: id,
  developerIds: ids.min(1, "Select at least one promoter."),
  status: z.enum(["confirmed", "suggested"]),
  evidence: z.string().trim().min(8, "Evidence is required: a URL or a note of at least 8 characters.").max(600),
  confidence: z.coerce.number().min(0).max(1),
  fromSuggestions: z.literal("1").optional(),
});
const memberSchema = z.object({ groupId: id, op: z.enum(["confirm", "suggest", "unlink", "dismiss"]), developerIds: ids.min(1, "Select at least one promoter."), note: z.string().trim().max(500) });
const overrideSchema = z.object({
  groupId: id,
  project: z.string().trim().min(1, "Enter a RERA ID, project slug or #id.").max(200),
  note: z.string().trim().min(8, "Say why this project belongs to this developer (8+ characters).").max(1000),
});

const err = (e: unknown): MapState => ({ ok: false, message: e instanceof z.ZodError ? e.issues[0]?.message ?? "Invalid input." : e instanceof Error ? e.message : "Failed." });
const all = (form: FormData, k: string) => form.getAll(k).map(String).filter(Boolean);

function done(groupId?: number) {
  clearDirectoryCache();
  revalidatePath("/admin/developers");
  if (groupId) revalidatePath(`/admin/developers/${groupId}`);
  revalidatePath("/developers");
  revalidatePath("/projects");
}

async function uploadLogo(file: FormDataEntryValue | null, groupId: number, brandName: string, userId: number): Promise<string | null> {
  if (!(file instanceof File) || file.size === 0) return null;
  if (file.size > MAX_LOGO_BYTES) throw new Error("Logo must be 2 MB or smaller.");
  const decoded = await decodeImage(Buffer.from(await file.arrayBuffer()), { svgWidth: 600 });
  if (!decoded.ok) throw new Error(`Logo not accepted: ${decoded.reason}.`);
  const { mediaId } = await storeAsset({
    image: decoded.image, phash: await dhash(decoded.image.body), kind: "logo", assetType: "logo", developerId: null,
    rightsHolder: brandName, sourceName: "Admin upload", sourceUrl: `admin-upload:${file.name}`.slice(0, 1000), pageUrl: "",
  });
  await setBrandLogo(groupId, mediaId, userId);
  return " Logo uploaded; it shows publicly after approval in Admin → Assets.";
}

export async function createBrandAction(_: MapState, form: FormData): Promise<MapState> {
  let newId: number;
  try {
    const user = await assertRole("editor");
    const b = brandSchema.parse({ name: form.get("name") ?? "", website: form.get("website") ?? "" });
    newId = await createBrand(b.name, b.website, user.id);
    await uploadLogo(form.get("logo"), newId, b.name, user.id);
    done(newId);
  } catch (e) {
    return err(e);
  }
  redirect(`/admin/developers/${newId}?created=1`);
}

export async function updateBrandAction(_: MapState, form: FormData): Promise<MapState> {
  try {
    const user = await assertRole("editor");
    const groupId = id.parse(form.get("groupId"));
    const b = brandSchema.parse({ name: form.get("name") ?? "", website: form.get("website") ?? "" });
    const changed = await updateBrand(groupId, b.name, b.website, user.id);
    const logo = await uploadLogo(form.get("logo"), groupId, b.name, user.id);
    done(groupId);
    return { ok: true, message: `${changed ? "Saved." : logo ? "" : "No changes."}${logo ?? ""}`.trim() };
  } catch (e) {
    return err(e);
  }
}

export async function linkPromotersAction(_: MapState, form: FormData): Promise<MapState> {
  try {
    const user = await assertRole("editor");
    const v = linkSchema.parse({
      groupId: form.get("groupId"), developerIds: all(form, "developerId"), status: form.get("status") ?? "confirmed",
      evidence: form.get("evidence") ?? "", confidence: form.get("confidence") || "0.8", fromSuggestions: form.get("fromSuggestions") || undefined,
    });
    const linked = await linkPromoters({ ...v, fromSuggestions: v.fromSuggestions === "1", userId: user.id });
    done(v.groupId);
    return { ok: true, message: linked.length ? `Linked ${linked.length} promoter row(s) as ${v.status}.` : "Already linked to this developer." };
  } catch (e) {
    return err(e);
  }
}

export async function memberAction(_: MapState, form: FormData): Promise<MapState> {
  try {
    const user = await assertRole("editor");
    // Per-row buttons send act="confirm:123"; bulk buttons send act="confirm:selected" with the ticked boxes.
    const [op, which] = String(form.get("act") ?? "").split(":");
    const v = memberSchema.parse({
      groupId: form.get("groupId"), op, note: form.get("note") ?? "",
      developerIds: which === "selected" ? all(form, "developerId") : [which],
    });
    if (v.op === "dismiss") {
      await dismissMappingSuggestions(v.groupId, v.developerIds, user.id);
      done(v.groupId);
      return { ok: true, message: `Dismissed ${v.developerIds.length} suggestion(s).` };
    }
    const n = await changeMembers(v.groupId, v.developerIds, v.op, user.id, v.note);
    done(v.groupId);
    const verb = v.op === "confirm" ? "Confirmed" : v.op === "suggest" ? "Marked as suggested" : "Unlinked";
    return { ok: n > 0, message: n > 0 ? `${verb}: ${n} promoter(s).` : "Nothing changed." };
  } catch (e) {
    return err(e);
  }
}

export async function setOverrideAction(_: MapState, form: FormData): Promise<MapState> {
  try {
    const user = await assertRole("editor");
    const v = overrideSchema.parse({ groupId: form.get("groupId"), project: form.get("project") ?? "", note: form.get("note") ?? "" });
    const p = await findProjectRef(v.project);
    if (!p) return { ok: false, message: "No project found for that RERA ID, slug or #id." };
    await setProjectOverride(v.groupId, p.id, v.note, user.id);
    done(v.groupId);
    return { ok: true, message: `“${p.name}” now belongs to this developer.` };
  } catch (e) {
    return err(e);
  }
}

export async function removeOverrideAction(_: MapState, form: FormData): Promise<MapState> {
  try {
    const user = await assertRole("editor");
    const groupId = id.parse(form.get("groupId"));
    const projectId = id.parse(form.get("projectId"));
    const ok = await removeProjectOverride(groupId, projectId, user.id);
    done(groupId);
    return ok ? { ok: true, message: "Override removed; the project follows its promoter again." } : { ok: false, message: "No such override." };
  } catch (e) {
    return err(e);
  }
}
