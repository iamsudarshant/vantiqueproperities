"use server";

import { revalidatePath } from "next/cache";
import { assertRole } from "@/lib/authz";
import { pool } from "@/lib/db";
import { confirmSuggestionMembers, dismissSuggestion, ensureBrandGroup, linkPromoter, openSuggestions, unlinkPromoter, validateLinkMeta } from "@/lib/entities/brands-db";
import { parseFilters, filterParams } from "@/lib/admin-filters";
import { bulkStrInputSchema, type BulkResult } from "@/lib/bulk/batch";
import { bulkFail, executeBulk } from "@/lib/bulk/server";
import type { BrandSuggestion } from "@/lib/entities/brands";
import { BRAND_SPEC, filterSuggestions } from "./brands/filters";

export type BrandFormState = { ok?: boolean; message?: string };

const s = (form: FormData, k: string) => String(form.get(k) ?? "").trim();
const intOf = (v: string) => {
  const n = Number(v.replace(/^#/, ""));
  return Number.isInteger(n) && n > 0 ? n : null;
};

async function tx<T>(fn: (conn: import("@/lib/pg-compat").PoolConnection) => Promise<T>): Promise<T> {
  const conn = await pool().getConnection();
  try {
    await conn.beginTransaction();
    const r = await fn(conn);
    await conn.commit();
    return r;
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
}

function done() {
  revalidatePath("/admin/promoters/brands");
  revalidatePath("/admin/promoters");
}

/** Attach a promoter to an existing brand (groupId) or to a new brand (brandName). Evidence + confidence required. */
export async function linkBrandAction(_: BrandFormState, form: FormData): Promise<BrandFormState> {
  try {
    const user = await assertRole("editor");
    const developerId = intOf(s(form, "developerId"));
    if (!developerId) return { ok: false, message: "Enter the promoter id (e.g. 421 or #421)." };
    const meta = validateLinkMeta(s(form, "evidence"), s(form, "confidence") || "0.8");
    if (!meta.ok) return { ok: false, message: meta.error };
    const groupId = intOf(s(form, "groupId"));
    const brandName = s(form, "brandName");
    if (!groupId && brandName.length < 2) return { ok: false, message: "Choose a brand, or type a new brand name." };
    const ids = await tx(async (conn) => {
      const gid = groupId ?? (await ensureBrandGroup(conn, brandName, s(form, "brandToken") || brandName.split(/\s+/)[0], user.id));
      return linkPromoter(conn, gid, { developerId, evidence: meta.evidence, confidence: meta.confidence, method: "manual", userId: user.id });
    });
    done();
    return { ok: true, message: ids.length ? `Linked ${ids.map((i) => `#${i}`).join(", ")}.` : "Already in this brand." };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : "Failed." };
  }
}

/** Reverse a link: the promoter returns to its previous group. */
export async function unlinkBrandAction(_: BrandFormState, form: FormData): Promise<BrandFormState> {
  try {
    const user = await assertRole("editor");
    const developerId = intOf(s(form, "developerId"));
    if (!developerId) return { ok: false, message: "Missing promoter id." };
    const note = s(form, "note") || "unlinked from Admin → Promoters → Brands";
    const ok = await tx((conn) => unlinkPromoter(conn, developerId, note, user.id));
    done();
    return ok ? { ok: true, message: `Promoter #${developerId} unlinked.` } : { ok: false, message: "No active brand link for this promoter." };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : "Failed." };
  }
}

/** One-click confirm: links every listed member of a suggestion (re-computed server-side, never trusted from the form). */
export async function confirmSuggestionAction(_: BrandFormState, form: FormData): Promise<BrandFormState> {
  try {
    const user = await assertRole("editor");
    const id = s(form, "suggestionId");
    const only = intOf(s(form, "developerId"));
    const sug = (await openSuggestions(pool())).find((x) => x.id === id);
    if (!sug) return { ok: false, message: "This suggestion is no longer open." };
    const members = sug.members.filter((m) => !only || m.developerId === only);
    if (!members.length) return { ok: false, message: "Nothing to link." };
    const linked = await confirmSuggestionMembers(pool(), sug, members, user.id);
    done();
    return { ok: true, message: `Linked ${linked.length} promoter row(s) to ${sug.brandName}.` };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : "Failed." };
  }
}

export async function dismissSuggestionAction(_: BrandFormState, form: FormData): Promise<BrandFormState> {
  try {
    const user = await assertRole("editor");
    const id = s(form, "suggestionId");
    const devId = intOf(s(form, "developerId"));
    if (!id || !devId) return { ok: false, message: "Missing suggestion." };
    await dismissSuggestion(pool(), id, devId, user.id);
    done();
    return { ok: true, message: `Dismissed #${devId} from this suggestion.` };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : "Failed." };
  }
}

/**
 * Bulk confirm / dismiss of whole suggestions (editor, like the one-click actions). Suggestions are re-computed on the
 * server; a suggestion is re-computed again before it is confirmed when an earlier item of this run touched one of its
 * promoters, so every confirm sees the same state the one-click confirm would.
 */
export async function bulkBrandSuggestionsAction(raw: unknown): Promise<BulkResult> {
  try {
    const parsed = bulkStrInputSchema.safeParse(raw);
    if (!parsed.success || !["confirm", "dismiss"].includes(parsed.data.decision)) return bulkFail(new Error("Invalid bulk request."));
    const input = parsed.data;
    const user = await assertRole("editor");
    const confirm = input.decision === "confirm";
    const f = parseFilters(input.filter ?? {}, BRAND_SPEC);
    let current = filterSuggestions(await openSuggestions(pool()), f);
    // Explicit selection: the members shown follow the same filter (e.g. companies only) as the page.
    const touched = new Set<number>();
    const find = async (id: string): Promise<BrandSuggestion | undefined> => {
      let sug = current.find((x) => x.id === id);
      if (sug && sug.members.some((m) => touched.has(m.developerId))) {
        current = filterSuggestions(await openSuggestions(pool()), f);
        sug = current.find((x) => x.id === id);
      }
      return sug;
    };
    const order = (ids: string[]) => [...ids].sort();
    const snapshot = order(current.map((x) => x.id));
    const res = await executeBulk<string>({
      input,
      actorId: user.id,
      entityType: "brand_suggestion",
      verb: confirm ? "Confirmed" : "Dismissed",
      each: async (id) => {
        const sug = await find(id);
        if (!sug) throw new Error("This suggestion is no longer open (or no longer matches the filter).");
        if (confirm) {
          const linked = await confirmSuggestionMembers(pool(), sug, sug.members, user.id);
          for (const m of sug.members) touched.add(m.developerId);
          for (const d of linked) touched.add(d);
        } else {
          for (const m of sug.members) await dismissSuggestion(pool(), sug.id, m.developerId, user.id);
        }
      },
      fetchAfter: async (after, limit) => snapshot.filter((id) => after == null || id > after).slice(0, limit),
      countAfter: async (after) => snapshot.filter((id) => after == null || id > after).length,
      filterApplied: filterParams(f),
    });
    done();
    return res;
  } catch (e) {
    return bulkFail(e);
  }
}
