"use server";

import { revalidatePath } from "next/cache";
import { approveDisplay, ASSET_FROM, assetDevelopers, assetWhere, deleteAsset, rejectAsset, resetReview, setAssetType, setPrimary } from "@/lib/assets/admin";
import { filterParams, parseFilters } from "@/lib/admin-filters";
import { bulkNumInputSchema, type BulkResult } from "@/lib/bulk/batch";
import { bulkFail, executeBulk } from "@/lib/bulk/server";
import { query } from "@/lib/db";
import { assetFilter, assetSpec } from "./filters";
import { runLogoForSite } from "@/lib/assets/run-logos";
import { assertRole } from "@/lib/authz";

export type FormState = { ok?: boolean; message?: string };

const PATH = "/admin/assets";

async function run(fn: (userId: number) => Promise<string>): Promise<FormState> {
  try {
    const user = await assertRole("editor");
    const message = await fn(user.id);
    revalidatePath(PATH);
    return { ok: true, message };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : "Action failed." };
  }
}

const id = (form: FormData, key = "assetId") => {
  const n = Number(form.get(key));
  if (!Number.isInteger(n) || n <= 0) throw new Error("Invalid request.");
  return n;
};

export async function approveAction(_: FormState, form: FormData): Promise<FormState> {
  return run((uid) => approveDisplay(id(form), String(form.get("note") ?? ""), form.get("confirm") === "yes", uid));
}

export async function reviewAction(_: FormState, form: FormData): Promise<FormState> {
  return run(async (uid) => {
    const assetId = id(form);
    switch (form.get("op")) {
      case "reject":
        return rejectAsset(assetId, String(form.get("note") ?? ""), uid);
      case "reset":
        return resetReview(assetId, uid);
      case "delete":
        return deleteAsset(assetId, uid);
      case "primary":
        return setPrimary(assetId, uid);
      default:
        throw new Error("Unknown action.");
    }
  });
}

export async function typeAction(_: FormState, form: FormData): Promise<FormState> {
  return run((uid) => setAssetType(id(form), String(form.get("assetType") ?? ""), uid));
}

/** Logo for one approved site, from the page (bounded: ≤ 4 image downloads, ~30 s with the 5 s politeness delay). */
export async function logoRunAction(_: FormState, form: FormData): Promise<FormState> {
  return run(async (uid) => {
    const r = await runLogoForSite(id(form, "siteId"), { actorId: uid, maxDownloads: 4 });
    if (r.status !== "done") return `No logo stored (${r.status.replace("_", " ")}): ${r.reason}`;
    const assigned = r.developers.filter((d) => d.assigned).length;
    return `Logo #${r.mediaId} stored for review; assigned to ${assigned} of ${r.developers.length} promoter entit${r.developers.length === 1 ? "y" : "ies"}.`;
  });
}

/* ---------- Bulk review (editor, like the single actions) ---------- */

export async function bulkAssetsAction(raw: unknown): Promise<BulkResult> {
  try {
    const parsed = bulkNumInputSchema.safeParse(raw);
    if (!parsed.success || !["approve", "reject"].includes(parsed.data.decision)) return bulkFail(new Error("Invalid bulk request."));
    const input = parsed.data;
    const user = await assertRole("editor");
    const approve = input.decision === "approve";
    const note = input.note ?? "";
    // Same rules as the single approval, checked once up front so nothing is half-done; approveDisplay re-checks per item.
    if (approve && !input.attest) return bulkFail(new Error("Tick the confirmation that permission or the source's terms allow republishing."));
    if (approve && note.trim().length < 10) return bulkFail(new Error("Describe the permission or terms that allow republishing (at least 10 characters)."));
    const devs = await assetDevelopers();
    const f = parseFilters(input.filter ?? {}, assetSpec(devs.map((d) => d.id)));
    const w = assetWhere({ ...assetFilter(f), status: "pending" });
    const res = await executeBulk<number>({
      input,
      actorId: user.id,
      entityType: "media_asset",
      verb: approve ? "Approved" : "Rejected",
      each: (id) => (approve ? approveDisplay(id, note, input.attest === true, user.id) : rejectAsset(id, note, user.id)),
      fetchAfter: async (after, limit) =>
        (await query<{ id: number }>(`SELECT m.id FROM ${ASSET_FROM} WHERE ${w.sql} AND m.id > ? ORDER BY m.id LIMIT ?`, [...w.params, after ?? 0, limit])).map((r) => Number(r.id)),
      countAfter: async (after) => Number((await query<{ n: number }>(`SELECT COUNT(*) n FROM ${ASSET_FROM} WHERE ${w.sql} AND m.id > ?`, [...w.params, after ?? 0]))[0]?.n ?? 0),
      filterApplied: filterParams(f),
    });
    revalidatePath(PATH);
    return res;
  } catch (e) {
    return bulkFail(e);
  }
}
