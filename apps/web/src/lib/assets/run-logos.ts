import "server-only";
import type { RowDataPacket } from "@/lib/pg-compat";
import { pool } from "../db";
import type { FetcherDeps } from "../enrich/fetcher";
import { decodeImage, type DecodedImage } from "./decode";
import { AssetFetcher } from "./download";
import { extractLogoCandidates, logoTier, looksLikeBanner, logoTooSmall, pickBestLogo, type DownloadedLogo } from "./logo";
import { dhash, findNearDuplicate } from "./phash";
import { audit, logFetch, recordJob, storeAsset, UNAUTOMATED_SOURCES } from "./store";

/**
 * Logo for the promoter(s) of ONE approved official developer site:
 * home page (robots.txt allowing) → candidates → polite download of the best few → rank → store the winner as
 * official_builder (not displayed) → developers.logo_asset_id for every promoter entity linked to the site.
 *
 * A logo that an editor approved, or chose by hand, is never replaced; a rejected image is never re-assigned.
 */

export type LogoRunResult = {
  siteId: number;
  label: string;
  status: "done" | "not_found" | "failed";
  reason: string;
  mediaId: number | null;
  developers: { id: number; assigned: boolean; note: string }[];
  candidates: number;
  downloaded: number;
  requests: number;
};

export const SOURCE_NAME_PREFIX = "Official website";
export const sourceNameFor = (label: string, host: string) => `${SOURCE_NAME_PREFIX}: ${label} (${host})`;

export async function runLogoForSite(
  siteId: number,
  opts: { actorId?: number | null; maxDownloads?: number; fetcher?: AssetFetcher } = {},
  deps: FetcherDeps = {},
): Promise<LogoRunResult> {
  const [[site]] = await pool().query<RowDataPacket[]>("SELECT id, url, host, label, status FROM developer_sites WHERE id = ?", [siteId]);
  if (!site) throw new Error("Site not found.");
  if (site.status !== "approved") throw new Error("Site is not approved.");
  const label = String(site.label);
  const devs = (await pool().query<RowDataPacket[]>("SELECT developer_id FROM developer_site_entities WHERE site_id = ? ORDER BY developer_id", [siteId]))[0].map((r) =>
    Number(r.developer_id),
  );
  const fetcher = opts.fetcher ?? new AssetFetcher(deps);
  const maxDownloads = opts.maxDownloads ?? 4;
  const result: LogoRunResult = { siteId, label, status: "not_found", reason: "", mediaId: null, developers: [], candidates: 0, downloaded: 0, requests: 0 };
  const sourceName = sourceNameFor(label, String(site.host));
  const primaryDev = devs[0] ?? null;

  const finish = async (status: LogoRunResult["status"], reason: string) => {
    result.status = status;
    result.reason = reason;
    result.requests = fetcher.requests;
    const sources = [
      { source: "developer_site_logo", url: String(site.url), status: status === "done" ? "found" : status, note: reason },
      ...UNAUTOMATED_SOURCES,
    ];
    for (const d of devs) {
      const dr = result.developers.find((x) => x.id === d);
      await recordJob("promoter", String(d), "developer_site_logo", status, { siteId, mediaId: result.mediaId, assigned: dr?.assigned ?? false, sources_checked: sources });
    }
    if (status !== "done") await logFetch({ runKind: "logo", siteId, developerId: primaryDev, pageUrl: String(site.url), decision: status === "failed" ? "failed" : "not_found", reason });
    await audit(opts.actorId ?? null, "assets.logo_run", "developer_site", String(siteId), {
      status, reason, mediaId: result.mediaId, developers: result.developers, candidates: result.candidates, downloaded: result.downloaded,
    });
    return result;
  };

  const page = await fetcher.getHtml(String(site.url));
  if (!page.ok) {
    const robots = /robots\.txt/.test(page.reason);
    if (robots) await logFetch({ runKind: "logo", siteId, developerId: primaryDev, pageUrl: String(site.url), decision: "skipped_robots", reason: page.reason });
    return finish(robots ? "not_found" : "failed", `home page not fetched: ${page.reason}`);
  }

  const candidates = extractLogoCandidates(page.body, page.finalUrl);
  result.candidates = candidates.length;
  const downloaded: (DownloadedLogo & { image: DecodedImage; finalUrl: string })[] = [];
  for (const c of candidates) {
    if (result.downloaded >= maxDownloads) break;
    // Stop early once an SVG (best tier) is in hand.
    if (downloaded.some((d) => logoTier(d) === 3)) break;
    const r = await fetcher.getImage(c.url);
    if (!r.ok) {
      await logFetch({
        runKind: "logo", siteId, developerId: primaryDev, pageUrl: page.finalUrl, imageUrl: c.url,
        decision: r.policy ? "policy_excluded" : r.robots ? "skipped_robots" : "failed", reason: `${c.note}: ${r.reason}`,
      });
      continue;
    }
    result.downloaded++;
    const dec = await decodeImage(r.body);
    if (!dec.ok) {
      await logFetch({ runKind: "logo", siteId, developerId: primaryDev, pageUrl: page.finalUrl, imageUrl: c.url, decision: "skipped_type", reason: `${c.note}: ${dec.reason}` });
      continue;
    }
    const d = { ...c, sourceFormat: dec.image.sourceFormat, width: dec.image.width, height: dec.image.height, hasAlpha: dec.image.hasAlpha, image: dec.image, finalUrl: r.finalUrl };
    if (logoTooSmall(d) || looksLikeBanner(d)) {
      await logFetch({
        runKind: "logo", siteId, developerId: primaryDev, pageUrl: page.finalUrl, imageUrl: c.url,
        decision: logoTooSmall(d) ? "skipped_small" : "skipped_type", reason: `${c.note}: ${d.width}×${d.height} ${logoTooSmall(d) ? "too small for a logo" : "looks like a share banner, not a logo"}`,
      });
      continue;
    }
    downloaded.push(d);
  }

  const best = pickBestLogo(downloaded) as (typeof downloaded)[number] | null;
  if (!best) return finish("not_found", candidates.length ? "no usable logo among the candidates" : "no logo candidates on the home page");
  for (const d of downloaded) {
    if (d === best) continue;
    await logFetch({ runKind: "logo", siteId, developerId: primaryDev, pageUrl: page.finalUrl, imageUrl: d.url, decision: "not_chosen", reason: `${d.note}: ${d.sourceFormat} ${d.width}×${d.height}, ranked below the chosen logo` });
  }

  const hash = await dhash(best.image.body);
  // Same picture already stored as one of these promoters' logos (e.g. a re-run or a re-encoded file)? Reuse it.
  const existing = devs.length
    ? (await pool().query<RowDataPacket[]>("SELECT id, phash, review_status FROM media_assets WHERE kind = 'logo' AND developer_id IN (?)", [devs]))[0]
    : [];
  const dup = findNearDuplicate(hash, existing.map((e) => ({ id: Number(e.id), phash: e.phash as string | null, review: String(e.review_status) })));
  let mediaId: number;
  if (dup) {
    mediaId = dup.id;
    await logFetch({ runKind: "logo", siteId, developerId: primaryDev, pageUrl: page.finalUrl, imageUrl: best.finalUrl, decision: "duplicate", reason: `same picture as asset #${dup.id} (distance ${dup.distance})`, mediaId });
  } else {
    const stored = await storeAsset({
      image: best.image, phash: hash, kind: "logo", assetType: "logo", developerId: primaryDev, rightsHolder: label, sourceName,
      sourceUrl: best.finalUrl, pageUrl: page.finalUrl,
    });
    mediaId = stored.mediaId;
    await logFetch({
      runKind: "logo", siteId, developerId: primaryDev, pageUrl: page.finalUrl, imageUrl: best.finalUrl, decision: stored.created ? "stored" : "duplicate",
      reason: `${best.note}: ${best.sourceFormat}${best.sourceFormat === "svg" ? " (rasterised to PNG)" : ""} ${best.width}×${best.height}${stored.created ? "" : " (identical file already stored)"}`, mediaId,
    });
  }
  result.mediaId = mediaId;

  const [[asset]] = await pool().query<RowDataPacket[]>("SELECT review_status FROM media_assets WHERE id = ?", [mediaId]);
  const rejected = asset?.review_status === "rejected";
  for (const d of devs) {
    if (rejected) {
      result.developers.push({ id: d, assigned: false, note: "this image was rejected by an editor" });
      continue;
    }
    const [[dev]] = await pool().query<RowDataPacket[]>(
      `SELECT d.logo_asset_id, m.review_status, m.source_name FROM developers d LEFT JOIN media_assets m ON m.id = d.logo_asset_id WHERE d.id = ?`,
      [d],
    );
    const current = dev?.logo_asset_id == null ? null : Number(dev.logo_asset_id);
    const replaceable =
      current == null || current === mediaId || dev.review_status == null /* dangling */ ||
      (dev.review_status === "pending" && String(dev.source_name ?? "").startsWith(SOURCE_NAME_PREFIX));
    if (!replaceable) {
      result.developers.push({ id: d, assigned: false, note: `kept existing logo #${current} (reviewed or chosen by an editor)` });
      continue;
    }
    if (current !== mediaId) {
      await pool().query("UPDATE developers SET logo_asset_id = ? WHERE id = ?", [mediaId, d]);
      await pool().query(
        "INSERT INTO record_history (entity, entity_id, field, old_value, new_value, source) VALUES ('developer', ?, 'logo_asset_id', ?, ?, ?)",
        [String(d), current == null ? null : String(current), String(mediaId), sourceName],
      );
    }
    result.developers.push({ id: d, assigned: true, note: current === mediaId ? "unchanged" : "logo set (awaiting display approval)" });
  }
  return finish("done", devs.length ? `logo #${mediaId} from ${best.note}` : `logo #${mediaId} stored; no promoter entity is linked to this site, so no developer was updated`);
}

/** All approved sites, one after another (each host is throttled independently). */
export async function runLogosForApprovedSites(opts: { actorId?: number | null; siteId?: number | null } = {}, deps: FetcherDeps = {}) {
  const [sites] = await pool().query<RowDataPacket[]>(
    `SELECT id FROM developer_sites WHERE status = 'approved' ${opts.siteId ? "AND id = ?" : ""} ORDER BY id`,
    opts.siteId ? [opts.siteId] : [],
  );
  const fetcher = new AssetFetcher(deps);
  const out: LogoRunResult[] = [];
  for (const s of sites) out.push(await runLogoForSite(Number(s.id), { actorId: opts.actorId, fetcher }, deps));
  return out;
}
