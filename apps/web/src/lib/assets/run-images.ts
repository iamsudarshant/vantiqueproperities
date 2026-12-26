import "server-only";
import type { RowDataPacket } from "@/lib/pg-compat";
import { pool } from "../db";
import { siteHost, type FetcherDeps } from "../enrich/fetcher";
import { decodeImage } from "./decode";
import { AssetFetcher, isPortalHost } from "./download";
import { choosePrimary, classifyImage, extractImageCandidates, skipAfterDownload, skipBeforeDownload } from "./images";
import { dhash, findNearDuplicate } from "./phash";
import { sourceNameFor } from "./run-logos";
import { audit, logFetch, recordJob, storeAsset, UNAUTOMATED_SOURCES } from "./store";

/**
 * Project images from official developer pages that the enrich crawler matched to a project and an editor
 * APPROVED (fact_candidates.status = 'approved', site still approved). Each page is re-fetched politely; its
 * <img> / JSON-LD images are classified, filtered (people, stock, icons, < 300 px), downloaded under robots.txt,
 * de-duplicated by perceptual hash against everything already linked to the project (MahaRERA plans included),
 * stored as official_builder (not displayed) and linked in project_media. One elevation per project is primary.
 */

export type PageWork = { projectId: number; projectName: string; developerId: number | null; siteId: number; siteLabel: string; siteHost: string; pageUrl: string };

export type ImagesRunSummary = {
  pages: number;
  pagesFetched: number;
  projects: number;
  stored: number;
  duplicates: number;
  skipped: Record<string, number>;
  primarySet: number;
  requests: number;
};

export async function listApprovedPages(opts: { siteId?: number | null; projectId?: number | null } = {}): Promise<PageWork[]> {
  const where: string[] = ["fc.status = 'approved'", "ds.status = 'approved'"];
  const params: unknown[] = [];
  if (opts.siteId) {
    where.push("ds.id = ?");
    params.push(opts.siteId);
  }
  if (opts.projectId) {
    where.push("fc.project_id = ?");
    params.push(opts.projectId);
  }
  const [rows] = await pool().query<RowDataPacket[]>(
    `SELECT DISTINCT fc.project_id, p.name project_name, p.developer_id, ds.id site_id, ds.label, ds.host, fc.source_url
       FROM fact_candidates fc
       JOIN developer_sites ds ON ds.id = fc.site_id
       JOIN projects p ON p.id = fc.project_id
      WHERE ${where.join(" AND ")}
      ORDER BY fc.project_id, fc.source_url`,
    params,
  );
  return rows.map((r) => ({
    projectId: Number(r.project_id), projectName: String(r.project_name), developerId: r.developer_id == null ? null : Number(r.developer_id),
    siteId: Number(r.site_id), siteLabel: String(r.label), siteHost: String(r.host), pageUrl: String(r.source_url),
  }));
}

async function projectAssets(projectId: number) {
  const [rows] = await pool().query<RowDataPacket[]>(
    `SELECT m.id, m.phash, m.sha256, m.asset_type, m.rights, m.display_approved, m.review_status, m.width, m.height, m.is_primary
       FROM project_media pm JOIN media_assets m ON m.id = pm.media_id WHERE pm.project_id = ?`,
    [projectId],
  );
  return rows.map((r) => ({
    id: Number(r.id), phash: (r.phash as string | null) ?? null, sha256: (r.sha256 as string | null) ?? null, assetType: (r.asset_type as string | null) ?? null,
    rights: String(r.rights), displayApproved: Number(r.display_approved) === 1, reviewStatus: String(r.review_status), width: r.width == null ? null : Number(r.width),
    height: r.height == null ? null : Number(r.height), isPrimary: Number(r.is_primary) === 1,
  }));
}

/** Keep an existing non-rejected primary (an editor may have chosen it); otherwise pick one elevation. */
export async function ensurePrimary(projectId: number): Promise<number | null> {
  const assets = await projectAssets(projectId);
  const current = assets.find((a) => a.isPrimary && a.reviewStatus !== "rejected" && a.assetType === "elevation");
  if (current) return null;
  const pick = choosePrimary(assets);
  if (!pick) return null;
  const ids = assets.map((a) => a.id);
  await pool().query("UPDATE media_assets SET is_primary = CASE WHEN id = ? THEN 1 ELSE 0 END WHERE id IN (?)", [pick.id, ids]);
  return pick.id;
}

export async function runProjectImages(
  opts: { siteId?: number | null; projectId?: number | null; actorId?: number | null; maxPerPage?: number; maxPerProject?: number } = {},
  deps: FetcherDeps = {},
): Promise<ImagesRunSummary> {
  const pages = await listApprovedPages(opts);
  const fetcher = new AssetFetcher(deps);
  const maxPerPage = opts.maxPerPage ?? 12;
  const maxPerProject = opts.maxPerProject ?? 30;
  const sum: ImagesRunSummary = { pages: pages.length, pagesFetched: 0, projects: 0, stored: 0, duplicates: 0, skipped: {}, primarySet: 0, requests: 0 };
  const bump = (k: string) => (sum.skipped[k] = (sum.skipped[k] ?? 0) + 1);

  const byProject = new Map<number, PageWork[]>();
  for (const p of pages) byProject.set(p.projectId, [...(byProject.get(p.projectId) ?? []), p]);

  for (const [projectId, work] of byProject) {
    sum.projects++;
    const known = await projectAssets(projectId);
    let downloadsForProject = 0;
    let storedForProject = 0;
    const pageNotes: { url: string; status: string; note?: string }[] = [];

    for (const w of work) {
      const base = { runKind: "project_images" as const, siteId: w.siteId, developerId: w.developerId, projectId, pageUrl: w.pageUrl };
      let samesite = false;
      try {
        samesite = siteHost(w.pageUrl) === w.siteHost;
      } catch {
        samesite = false;
      }
      if (!samesite) {
        await logFetch({ ...base, decision: "skipped_type", reason: `page is not on the approved site ${w.siteHost}` });
        pageNotes.push({ url: w.pageUrl, status: "skipped", note: "not on the approved site" });
        continue;
      }
      const page = await fetcher.getHtml(w.pageUrl);
      if (!page.ok) {
        await logFetch({ ...base, decision: /robots\.txt/.test(page.reason) ? "skipped_robots" : "failed", reason: page.reason });
        pageNotes.push({ url: w.pageUrl, status: "failed", note: page.reason });
        continue;
      }
      sum.pagesFetched++;
      let downloadsOnPage = 0;
      for (const c of extractImageCandidates(page.body, page.finalUrl)) {
        const imgBase = { ...base, pageUrl: page.finalUrl, imageUrl: c.url };
        if (isPortalHost(c.url)) {
          bump("policy_excluded");
          await logFetch({ ...imgBase, decision: "policy_excluded", reason: "listing portal / social network host" });
          continue;
        }
        const pre = skipBeforeDownload(c);
        if (pre) {
          bump(pre.decision);
          await logFetch({ ...imgBase, decision: pre.decision, reason: pre.reason });
          continue;
        }
        if (downloadsOnPage >= maxPerPage || downloadsForProject >= maxPerProject) {
          bump("limit");
          continue;
        }
        downloadsOnPage++;
        downloadsForProject++;
        const r = await fetcher.getImage(c.url);
        if (!r.ok) {
          const decision = r.policy ? "policy_excluded" : r.robots ? "skipped_robots" : "failed";
          bump(decision);
          await logFetch({ ...imgBase, decision, reason: r.reason });
          continue;
        }
        const dec = await decodeImage(r.body);
        if (!dec.ok) {
          bump("skipped_type");
          await logFetch({ ...imgBase, decision: "skipped_type", reason: dec.reason });
          continue;
        }
        if (dec.image.sourceFormat === "svg") {
          bump("skipped_type");
          await logFetch({ ...imgBase, decision: "skipped_type", reason: "SVG graphics are not project photos/plans" });
          continue;
        }
        const small = skipAfterDownload(dec.image.width, dec.image.height);
        if (small) {
          bump(small.decision);
          await logFetch({ ...imgBase, decision: small.decision, reason: small.reason });
          continue;
        }
        const hash = await dhash(dec.image.body);
        const dup = findNearDuplicate(hash, known);
        if (dup) {
          sum.duplicates++;
          await logFetch({ ...imgBase, decision: "duplicate", reason: `same picture as asset #${dup.id} (${dup.rights}, distance ${dup.distance})`, mediaId: dup.id });
          continue;
        }
        const assetType = classifyImage(c);
        const stored = await storeAsset({
          image: dec.image, phash: hash, kind: assetType === "floor_plan" ? "floor_plan" : "image", assetType, developerId: w.developerId,
          rightsHolder: w.siteLabel, sourceName: sourceNameFor(w.siteLabel, w.siteHost), sourceUrl: r.finalUrl, pageUrl: page.finalUrl,
        });
        await pool().query("INSERT IGNORE INTO project_media (project_id, media_id, role, sort) VALUES (?, ?, ?, 100)", [projectId, stored.mediaId, assetType]);
        const [[row]] = await pool().query<RowDataPacket[]>("SELECT rights, display_approved, review_status, asset_type FROM media_assets WHERE id = ?", [stored.mediaId]);
        known.push({
          id: stored.mediaId, phash: hash, sha256: null, assetType: (row?.asset_type as string) ?? assetType, rights: String(row?.rights ?? "official_builder"),
          displayApproved: Number(row?.display_approved) === 1, reviewStatus: String(row?.review_status ?? "pending"), width: dec.image.width, height: dec.image.height, isPrimary: false,
        });
        if (stored.created) {
          sum.stored++;
          storedForProject++;
        } else sum.duplicates++;
        await logFetch({
          ...imgBase, decision: stored.created ? "stored" : "duplicate", mediaId: stored.mediaId,
          reason: `${assetType}; ${dec.image.width}×${dec.image.height}${stored.created ? "" : " (identical file already stored)"}`,
        });
      }
      pageNotes.push({ url: w.pageUrl, status: "fetched" });
    }

    const primary = await ensurePrimary(projectId);
    if (primary) sum.primarySet++;
    const [[rera]] = await pool().query<RowDataPacket[]>("SELECT MIN(rera_id) rera_id FROM rera_registrations WHERE project_id = ?", [projectId]);
    if (rera?.rera_id) {
      const status = storedForProject > 0 ? "done" : pageNotes.some((p) => p.status === "fetched") ? "not_found" : "failed";
      await recordJob("rera", String(rera.rera_id), "developer_site_images", status, {
        projectId, stored: storedForProject, primary, sources_checked: [{ source: "developer_site_images", pages: pageNotes }, ...UNAUTOMATED_SOURCES],
      });
    }
  }
  sum.requests = fetcher.requests;
  await audit(opts.actorId ?? null, "assets.project_images_run", "developer_site", opts.siteId ? String(opts.siteId) : "all", sum);
  return sum;
}
