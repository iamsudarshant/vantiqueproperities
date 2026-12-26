import "server-only";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { pool, query } from "../db";
import { USER_AGENT } from "../enrich/fetcher";
import { isAllowed, parseRobots, type RobotsPolicy } from "../enrich/robots";
import { appendChunk, completeUpload, startUpload, videoQueueIdle } from "../field/media-store";
import { readCapped } from "../media-sources/client";
import { extractMpe, isMpeProjectUrl } from "./adapters";
import { MARKET_CACHE_DIR, matchExtract } from "./collect";

/**
 * Photos, floor plans, videos, PDFs and YouTube links from Mumbai Property Exchange project pages, for projects we
 * hold (owner permission 2026-12-17: rights "licensed", shown publicly, credited "Mumbai Property Exchange").
 *
 * Works from the page cache the collector wrote (data/raw/market/mpe), so it costs no page requests; each media file
 * is requested once (media_assets.source_url de-duplicates), one request at a time, ≥ minDelayMs apart, robots.txt
 * honoured, and the run stops at the first 403/429. Files go through the staff upload pipeline (photo compression,
 * EXIF/GPS stripping, ffmpeg video compression with poster, SHA-256 de-duplication).
 */

export const MPE_RIGHTS_HOLDER = "Mumbai Property Exchange";
export const MPE_PERMISSION = "Owner permission attestation 2026-12-17 (Mumbai Property Exchange data, photos and videos)";
const ORIGIN = "https://www.mumbaipropertyexchange.com";
const CAP = { image: 25 * 1024 * 1024, pdf: 50 * 1024 * 1024, video: 400 * 1024 * 1024 } as const;

export type MediaRunOptions = {
  maxFiles: number;
  minDelayMs: number;
  /** Projects without a public photo first (default true). */
  needyFirst?: boolean;
  kinds?: Array<"image" | "floor_plan" | "video" | "pdf" | "youtube">;
  dryRun?: boolean;
  log?: (l: string) => void;
};

export type MediaRunReport = {
  pages: number; matched: number; queued: number; fetched: number; stored: number; linkedExisting: number; youtube: number;
  failed: number; skippedRobots: number; stoppedBy: "done" | "refused" | "limit"; bytes: number;
};

type Item = { projectId: number; pageUrl: string; url: string; kind: "image" | "floor_plan" | "video" | "pdf"; role: string; title: string };

/** Cached MPE project pages, read one at a time: the cache holds thousands of pages (Common Crawl import), so
 *  holding every body in memory at once ran the media job out of heap. */
function* cachedPages(): Generator<{ url: string; body: string }> {
  const dir = path.join(MARKET_CACHE_DIR, "mpe");
  let names: string[] = [];
  try {
    names = readdirSync(dir).filter((f) => f.endsWith(".json"));
  } catch {
    return;
  }
  for (const f of names) {
    let page: { url: string; body: string } | null = null;
    try {
      const meta = JSON.parse(readFileSync(path.join(dir, f), "utf8")) as { url: string; status?: number };
      if (!isMpeProjectUrl(meta.url)) continue;
      page = { url: meta.url, body: readFileSync(path.join(dir, f.replace(/\.json$/, ".body")), "utf8") };
    } catch {
      /* unreadable cache entry: skip */
    }
    if (page) yield page;
  }
}

async function adminActor(): Promise<number> {
  const admins = (process.env.ADMIN_EMAILS ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  const rows = await query<{ id: number }>(
    `SELECT id FROM users WHERE role = 'admin' AND is_active = 1 ${admins.length ? "AND email IN (?)" : ""} ORDER BY id LIMIT 1`,
    admins.length ? [admins] : [],
  );
  if (!rows[0]) throw new Error("No active admin user to record as the importer.");
  return Number(rows[0].id);
}

const kindOfFile = (u: string): "video" | "pdf" | "image" => (/\.(mp4|webm|mov)$/i.test(new URL(u).pathname) ? "video" : /\.pdf$/i.test(new URL(u).pathname) ? "pdf" : "image");

export async function runMpeMedia(o: MediaRunOptions): Promise<MediaRunReport> {
  const log = o.log ?? (() => {});
  const kinds = new Set(o.kinds ?? ["image", "floor_plan", "video", "pdf", "youtube"]);
  const r: MediaRunReport = { pages: 0, matched: 0, queued: 0, fetched: 0, stored: 0, linkedExisting: 0, youtube: 0, failed: 0, skippedRobots: 0, stoppedBy: "done", bytes: 0 };
  const actor = o.dryRun ? 0 : await adminActor();

  // 1. Pages → matched projects → wanted files.
  const items: Item[] = [];
  const youtube: Array<{ projectId: number; id: string; pageUrl: string; name: string }> = [];
  for (const page of cachedPages()) {
    r.pages++;
    const e = extractMpe(page.body, page.url);
    // RERA-numbered pages only: legacy pre-RERA listings rarely match, and name matching is slow over thousands of pages.
    if (!e?.extra || !e.reraIds.length) continue;
    const m = await matchExtract(e);
    if (!m.ok) continue;
    r.matched++;
    const x = e.extra;
    const name = e.name ?? "Project";
    const add = (url: string, kind: Item["kind"], role: string, title: string) => kinds.has(kind) && items.push({ projectId: m.projectId, pageUrl: page.url, url, kind, role, title });
    x.images.forEach((u, i) => add(u, "image", i === 0 ? "elevation" : "gallery", `${name}${i ? ` photo ${i + 1}` : ""}`));
    x.floorPlans.forEach((u, i) => add(u, "floor_plan", "floor_plan", `${name} floor plan ${i + 1}`));
    x.videos.forEach((u, i) => add(u, "video", "video", `${name} video ${i + 1}`));
    x.documents.forEach((u, i) => add(u, "pdf", "brochure", `${name} document ${i + 1}`));
    if (kinds.has("youtube")) for (const id of x.youtube) youtube.push({ projectId: m.projectId, id, pageUrl: page.url, name });
  }

  // 2. YouTube: embeds only (nothing downloaded).
  for (const y of youtube) {
    const embed = `https://www.youtube-nocookie.com/embed/${y.id}`;
    const [have] = await query<{ id: number }>(
      "SELECT m.id FROM media_assets m JOIN project_media pm ON pm.media_id = m.id WHERE pm.project_id = ? AND m.external_url = ?",
      [y.projectId, embed],
    );
    if (have || o.dryRun) continue;
    const [res] = await pool().query<import("@/lib/pg-compat").ResultSetHeader>(
      `INSERT INTO media_assets (kind, external_url, rights, rights_holder, licence, permission_evidence_url, attribution, uploaded_by, source_name, source_page_url, display_approved, review_status, reviewed_at, fetched_at)
       VALUES ('video_embed', ?, 'platform_embed', ?, ?, ?, ?, ?, ?, ?, 1, 'approved', UTC_TIMESTAMP(), UTC_TIMESTAMP())`,
      [embed, MPE_RIGHTS_HOLDER, MPE_PERMISSION.slice(0, 200), y.pageUrl, MPE_RIGHTS_HOLDER, actor, MPE_RIGHTS_HOLDER, y.pageUrl],
    );
    await pool().query(
      `INSERT IGNORE INTO project_media (project_id, media_id, role, title, sort, added_by, added_at)
       SELECT ?, ?, 'video', ?, COALESCE(MAX(sort), 0) + 1, ?, UTC_TIMESTAMP() FROM project_media WHERE project_id = ?`,
      [y.projectId, res.insertId, `${y.name} video`.slice(0, 200), actor, y.projectId],
    );
    r.youtube++;
  }

  // 3. Skip files already imported (by URL); link them if this project lacks them.
  const todo: Item[] = [];
  for (const it of items) {
    const [have] = await query<{ id: number; linked: number }>(
      "SELECT m.id, EXISTS(SELECT 1 FROM project_media pm WHERE pm.media_id = m.id AND pm.project_id = ?) linked FROM media_assets m WHERE m.source_url = ? LIMIT 1",
      [it.projectId, it.url],
    );
    if (!have) todo.push(it);
    else if (!Number(have.linked) && !o.dryRun) {
      await pool().query(
        `INSERT IGNORE INTO project_media (project_id, media_id, role, title, sort, added_by, added_at)
         SELECT ?, ?, ?, ?, COALESCE(MAX(sort), 0) + 1, ?, UTC_TIMESTAMP() FROM project_media WHERE project_id = ?`,
        [it.projectId, have.id, it.role, it.title.slice(0, 200), actor, it.projectId],
      );
      r.linkedExisting++;
    }
  }
  if (o.needyFirst !== false && todo.length) {
    const ids = [...new Set(todo.map((t) => t.projectId))];
    const rows = await query<{ project_id: number; n: number }>(
      `SELECT pm.project_id, COUNT(*) n FROM project_media pm JOIN media_assets m ON m.id = pm.media_id
        WHERE pm.project_id IN (${ids.map(() => "?").join(",")}) AND m.kind = 'image' AND m.is_public = 1 AND m.display_approved = 1 GROUP BY pm.project_id`,
      ids,
    );
    const photos = new Map(rows.map((x) => [Number(x.project_id), Number(x.n)]));
    const rank = (t: Item) => (photos.get(t.projectId) ? 1 : 0) * 10 + ({ image: 0, floor_plan: 1, pdf: 2, video: 3 } as const)[t.kind];
    todo.sort((a, b) => rank(a) - rank(b));
  }
  r.queued = todo.length;
  log(`${r.pages} cached page(s), ${r.matched} matched; ${todo.length} file(s) to fetch, ${r.linkedExisting} linked from earlier runs, ${r.youtube} YouTube link(s) added.`);
  if (o.dryRun || !todo.length) return r;

  // 4. Fetch politely, one at a time.
  const robotsRes = await fetch(`${ORIGIN}/robots.txt`, { headers: { "User-Agent": USER_AGENT } });
  if (robotsRes.status === 403 || robotsRes.status === 429) {
    r.stoppedBy = "refused";
    return r;
  }
  const robots: RobotsPolicy = parseRobots(robotsRes.ok ? await robotsRes.text() : "", USER_AGENT);
  let last = Date.now();
  for (const it of todo) {
    if (r.fetched >= o.maxFiles) {
      r.stoppedBy = "limit";
      break;
    }
    const u = new URL(it.url);
    if (!isAllowed(robots, u.pathname + u.search)) {
      r.skippedRobots++;
      continue;
    }
    const wait = last + o.minDelayMs - Date.now();
    if (wait > 0) await new Promise((res) => setTimeout(res, wait));
    last = Date.now();
    const fileKind = kindOfFile(it.url);
    let body: Buffer | null = null;
    try {
      const res = await fetch(it.url, { headers: { "User-Agent": USER_AGENT, Referer: it.pageUrl }, redirect: "follow", signal: AbortSignal.timeout(fileKind === "video" ? 15 * 60_000 : 60_000) });
      if (res.status === 403 || res.status === 429) {
        log(`  refused (${res.status}) at ${it.url}: stopping.`);
        r.stoppedBy = "refused";
        break;
      }
      if (!res.ok) {
        r.failed++;
        log(`  ✗ ${res.status} ${it.url}`);
        continue;
      }
      body = await readCapped(res, CAP[fileKind]);
    } catch (e) {
      r.failed++;
      log(`  ✗ ${it.url}: ${e instanceof Error ? e.message : e}`);
      continue;
    }
    r.fetched++;
    if (!body || !body.length) {
      r.failed++;
      log(`  ✗ too large or empty: ${it.url}`);
      continue;
    }
    r.bytes += body.length;
    try {
      const role = fileKind === "pdf" ? "brochure" : fileKind === "video" ? "video" : it.role;
      const { id } = await startUpload(
        { projectId: it.projectId, role, title: it.title.slice(0, 200), rights: "licensed", rightsHolder: MPE_RIGHTS_HOLDER, attribution: MPE_RIGHTS_HOLDER, evidenceUrl: it.pageUrl },
        { name: path.basename(u.pathname), size: body.length },
        actor,
      );
      for (let off = 0; off < body.length; off += 8 * 1024 * 1024) await appendChunk(id, off, body.subarray(off, off + 8 * 1024 * 1024), actor);
      const done = await completeUpload(id, actor);
      await pool().query(
        `UPDATE media_assets SET source_name = ?, source_url = COALESCE(source_url, ?), source_page_url = COALESCE(source_page_url, ?), licence = COALESCE(licence, ?),
                fetched_at = UTC_TIMESTAMP() WHERE id = ?`,
        [MPE_RIGHTS_HOLDER, it.url, it.pageUrl, MPE_PERMISSION.slice(0, 200), done.mediaId],
      );
      if (done.duplicate) r.linkedExisting++;
      else r.stored++;
      if (r.fetched % 25 === 0) log(`  … ${r.fetched} fetched, ${r.stored} stored, ${Math.round(r.bytes / 1048576)} MB`);
    } catch (e) {
      r.failed++;
      log(`  ✗ store ${it.url}: ${e instanceof Error ? e.message : e}`);
    }
  }
  log("Waiting for video compression to finish…");
  await videoQueueIdle();
  return r;
}
