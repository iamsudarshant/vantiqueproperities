"use server";

import { revalidatePath } from "next/cache";
import { assertRole } from "@/lib/authz";
import { crawlSiteById } from "@/lib/enrich/crawl";
import { approveFact, FACT_FROM, factWhere, rejectFact } from "@/lib/enrich/facts";
import { filterParams, parseFilters } from "@/lib/admin-filters";
import { bulkNumInputSchema, type BulkResult } from "@/lib/bulk/batch";
import { bulkFail, executeBulk } from "@/lib/bulk/server";
import { query } from "@/lib/db";
import { factFilter, factSpec } from "./filters";
import { addSite, checkSiteRobots, linkDeveloper, listSites, removeSite, setSiteStatus, unlinkDeveloper } from "@/lib/enrich/sites";

export type FormState = { ok?: boolean; message?: string };

const PATH = "/admin/enrichment";

async function run(min: "editor" | "admin", fn: (userId: number) => Promise<string>): Promise<FormState> {
  try {
    const user = await assertRole(min);
    const message = await fn(user.id);
    revalidatePath(PATH);
    return { ok: true, message };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : "Action failed." };
  }
}

const id = (form: FormData, key: string) => {
  const n = Number(form.get(key));
  if (!Number.isInteger(n) || n <= 0) throw new Error("Invalid request.");
  return n;
};

/* ---------- Official sites (admin) ---------- */

export async function addSiteAction(_: FormState, form: FormData): Promise<FormState> {
  return run("admin", async (uid) => {
    await addSite(
      {
        url: String(form.get("url") ?? ""),
        label: String(form.get("label") ?? ""),
        evidence: String(form.get("evidence") ?? ""),
        developerRef: String(form.get("developerRef") ?? ""),
      },
      uid,
    );
    return "Site added. Check its robots.txt before crawling.";
  });
}

export async function linkEntityAction(_: FormState, form: FormData): Promise<FormState> {
  return run("admin", async (uid) => {
    const dev = await linkDeveloper(id(form, "siteId"), String(form.get("developerRef") ?? ""), uid);
    return `Linked ${dev.legal_name}.`;
  });
}

export async function unlinkEntityAction(_: FormState, form: FormData): Promise<FormState> {
  return run("admin", async (uid) => {
    await unlinkDeveloper(id(form, "siteId"), id(form, "developerId"), uid);
    return "Promoter unlinked.";
  });
}

export async function siteStatusAction(_: FormState, form: FormData): Promise<FormState> {
  return run("admin", async (uid) => {
    const status = form.get("status") === "approved" ? "approved" : "disabled";
    await setSiteStatus(id(form, "siteId"), status, uid);
    return status === "approved" ? "Site enabled." : "Site disabled; it will not be crawled.";
  });
}

export async function removeSiteAction(_: FormState, form: FormData): Promise<FormState> {
  return run("admin", async (uid) => {
    await removeSite(id(form, "siteId"), uid);
    return "Site removed. Its reviewed facts are kept.";
  });
}

/* ---------- robots.txt / crawl (editor) ---------- */

export async function checkRobotsAction(_: FormState, form: FormData): Promise<FormState> {
  return run("editor", async (uid) => {
    const r = await checkSiteRobots(id(form, "siteId"), uid);
    return `${r.allowed ? "Allowed" : "Not allowed"}: ${r.note}`;
  });
}

/** Bounded, synchronous crawl from the admin page: ≤ 10 pages and ≤ 75 s. Use npm run enrich:sites for full runs. */
export async function crawlNowAction(_: FormState, form: FormData): Promise<FormState> {
  return run("editor", async (uid) => {
    const r = await crawlSiteById(id(form, "siteId"), { maxPages: 10, timeBudgetMs: 75_000, actorId: uid });
    if (!r.report.robots.allowed) return `Not crawled: ${r.report.robots.note}`;
    return `Fetched ${r.report.pagesFetched} page(s) (${r.report.stoppedBy.replace("_", " ")}); ${r.pagesMatched} matched a project; ${r.candidatesNew} new fact(s) to review.`;
  });
}

/* ---------- Fact review (editor) ---------- */

export async function reviewFactAction(_: FormState, form: FormData): Promise<FormState> {
  return run("editor", async (uid) => {
    const factId = id(form, "factId");
    if (form.get("decision") === "approve") return (await approveFact(factId, uid)).message;
    await rejectFact(factId, uid, String(form.get("note") ?? ""));
    return "Rejected.";
  });
}

/* ---------- Bulk fact review (editor, like the single review) ---------- */

export async function bulkFactsAction(raw: unknown): Promise<BulkResult> {
  try {
    const parsed = bulkNumInputSchema.safeParse(raw);
    if (!parsed.success || !["approve", "reject"].includes(parsed.data.decision)) return bulkFail(new Error("Invalid bulk request."));
    const input = parsed.data;
    const user = await assertRole("editor");
    const approve = input.decision === "approve";
    const sites = await listSites();
    const f = parseFilters(input.filter ?? {}, factSpec(sites.map((s) => s.id)));
    // Bulk only ever acts on PENDING facts, whatever status tab the filter came from.
    const w = factWhere({ ...factFilter(f), status: "pending" });
    const res = await executeBulk<number>({
      input,
      actorId: user.id,
      entityType: "fact_candidate",
      verb: approve ? "Approved" : "Rejected",
      each: (id) => (approve ? approveFact(id, user.id) : rejectFact(id, user.id, input.note ?? "")),
      fetchAfter: async (after, limit) =>
        (await query<{ id: number }>(`SELECT f.id FROM ${FACT_FROM} WHERE ${w.sql} AND f.id > ? ORDER BY f.id LIMIT ?`, [...w.params, after ?? 0, limit])).map((r) => Number(r.id)),
      countAfter: async (after) => Number((await query<{ n: number }>(`SELECT COUNT(*) n FROM ${FACT_FROM} WHERE ${w.sql} AND f.id > ?`, [...w.params, after ?? 0]))[0]?.n ?? 0),
      filterApplied: filterParams(f),
    });
    revalidatePath(PATH);
    return res;
  } catch (e) {
    return bulkFail(e);
  }
}
