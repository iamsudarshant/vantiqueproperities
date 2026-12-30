import "server-only";
import type { RowDataPacket } from "@/lib/pg-compat";
import { pool } from "../db";
import { parseOsmRef } from "./osm-tags";
import type { MediaSource, ProjectCtx } from "./types";
import { isAreaPin } from "../area-pin";

/**
 * What we already hold that ties a project to an image source (read-only queries):
 *  - developer pages: fact_candidates APPROVED by an editor on an APPROVED developer_site (same rule as
 *    src/lib/assets/run-images.ts listApprovedPages);
 *  - OSM elements / Wikidata items: APPROVED location_candidates (the pin we publish is that element);
 *  - brochures: brochure_pdf media already stored and linked to the project.
 */

export async function loadProjects(ids: number[]): Promise<ProjectCtx[]> {
  if (!ids.length) return [];
  const db = pool();
  const [rows] = await db.query<RowDataPacket[]>(
    "SELECT id, name, developer_id, lat, lng, location_status, location_accuracy_m FROM projects WHERE id IN (?) ORDER BY id",
    [ids],
  );
  const map = new Map<number, ProjectCtx>();
  for (const r of rows) {
    map.set(Number(r.id), {
      id: Number(r.id), name: String(r.name), developerId: r.developer_id == null ? null : Number(r.developer_id),
      lat: r.lat == null ? null : Number(r.lat), lng: r.lng == null ? null : Number(r.lng), locationStatus: isAreaPin(r.location_accuracy_m) && r.location_status !== "verified" ? "pending" : String(r.location_status),
      pages: [], osm: [], wikidata: [], brochures: [], publicImages: 0,
    });
  }
  const [pages] = await db.query<RowDataPacket[]>(
    `SELECT DISTINCT fc.project_id, fc.source_url, ds.id site_id, ds.label, ds.host
       FROM fact_candidates fc JOIN developer_sites ds ON ds.id = fc.site_id
      WHERE fc.status = 'approved' AND ds.status = 'approved' AND fc.project_id IN (?)
      ORDER BY fc.project_id, fc.source_url`,
    [ids],
  );
  for (const p of pages) {
    map.get(Number(p.project_id))?.pages.push({ url: String(p.source_url), siteId: Number(p.site_id), siteLabel: String(p.label), siteHost: String(p.host) });
  }
  const [locs] = await db.query<RowDataPacket[]>(
    "SELECT project_id, method, score, source_ref, evidence_json FROM location_candidates WHERE status = 'approved' AND project_id IN (?)",
    [ids],
  );
  for (const l of locs) {
    const ctx = map.get(Number(l.project_id));
    if (!ctx) continue;
    const score = Number(l.score);
    const osm = parseOsmRef(l.source_ref as string | null);
    if (osm && !ctx.osm.some((o) => o.type === osm.type && o.id === osm.id)) ctx.osm.push({ ref: `${osm.type}/${osm.id}`, ...osm, score });
    const fromRef = /wikidata\.org\/wiki\/(Q\d+)/.exec(String(l.source_ref ?? ""))?.[1];
    if (fromRef && !ctx.wikidata.some((w) => w.qid === fromRef)) ctx.wikidata.push({ qid: fromRef, basis: "wikidata_pin", score });
    // geoverify evidence cites the Wikidata item that agreed with the pin ("ref": "https://www.wikidata.org/wiki/Q…").
    for (const m of String(l.evidence_json ?? "").matchAll(/wikidata\.org\/wiki\/(Q\d+)/g)) {
      if (!ctx.wikidata.some((w) => w.qid === m[1])) ctx.wikidata.push({ qid: m[1], basis: "pin_evidence_wikidata", score });
    }
  }
  const [bro] = await db.query<RowDataPacket[]>(
    `SELECT pm.project_id, m.id, m.storage_key, m.rights FROM project_media pm JOIN media_assets m ON m.id = pm.media_id
      WHERE m.kind = 'brochure_pdf' AND m.storage_key IS NOT NULL AND pm.project_id IN (?)`,
    [ids],
  );
  for (const b of bro) map.get(Number(b.project_id))?.brochures.push({ mediaId: Number(b.id), storageKey: String(b.storage_key), rights: String(b.rights) });
  const [pub] = await db.query<RowDataPacket[]>(
    `SELECT pm.project_id, COUNT(*) n FROM project_media pm JOIN media_assets m ON m.id = pm.media_id
      WHERE m.is_public = 1 AND m.kind = 'image' AND pm.project_id IN (?) GROUP BY pm.project_id`,
    [ids],
  );
  for (const p of pub) {
    const ctx = map.get(Number(p.project_id));
    if (ctx) ctx.publicImages = Number(p.n);
  }
  return ids.map((id) => map.get(id)).filter((x): x is ProjectCtx => !!x);
}

/**
 * Projects with at least one usable signal for the requested sources, fewest public images first.
 * Used when no --project is given.
 */
export async function selectProjects(sources: MediaSource[], limit: number): Promise<number[]> {
  const parts: string[] = [];
  if (sources.includes("developer_site") || sources.includes("developer_youtube")) {
    parts.push(`SELECT fc.project_id pid FROM fact_candidates fc JOIN developer_sites ds ON ds.id = fc.site_id WHERE fc.status = 'approved' AND ds.status = 'approved'`);
  }
  if (sources.includes("wikimedia_commons") || sources.includes("developer_youtube")) {
    parts.push(`SELECT project_id pid FROM location_candidates WHERE status = 'approved' AND (method = 'osm_name_match' OR source_ref LIKE '%wikidata.org%')`);
  }
  if (sources.includes("brochure_pdf")) {
    parts.push(`SELECT pm.project_id pid FROM project_media pm JOIN media_assets m ON m.id = pm.media_id WHERE m.kind = 'brochure_pdf' AND m.storage_key IS NOT NULL`);
  }
  // Openverse's robots.txt refuses its API and Mapillary needs a token: neither may select projects on its own, or
  // every verified project floods the list ahead of those with a real developer page / Wikidata signal (2026-11-25).
  if (sources.includes("mapillary") && process.env.MAPILLARY_TOKEN) {
    parts.push(`SELECT id pid FROM projects WHERE is_published = 1 AND location_status = 'verified'`);
  }
  if (!parts.length) return [];
  const [rows] = await pool().query<RowDataPacket[]>(
    `SELECT s.pid, (SELECT COUNT(*) FROM project_media pm JOIN media_assets m ON m.id = pm.media_id WHERE pm.project_id = s.pid AND m.is_public = 1 AND m.kind = 'image') imgs
       FROM (SELECT DISTINCT pid FROM (${parts.join(" UNION ")}) u) s
      ORDER BY imgs, s.pid LIMIT ?`,
    [limit],
  );
  return rows.map((r) => Number(r.pid));
}

/** URLs already stored (any project) and candidate rows already recorded per project: never queued twice. */
export async function knownUrls(projectIds: number[]): Promise<{ stored: Set<string>; candidates: Set<string> }> {
  const [stored] = await pool().query<RowDataPacket[]>("SELECT source_url FROM media_assets WHERE source_url IS NOT NULL");
  const candidates = new Set<string>();
  try {
    if (projectIds.length) {
      const [rows] = await pool().query<RowDataPacket[]>(// skipped / failed rows are retried (a robots.txt, contact-URL or network problem may be fixed by now).
      "SELECT project_id, image_url FROM media_source_candidates WHERE project_id IN (?) AND status NOT IN ('skipped', 'failed')", [projectIds]);
      for (const r of rows) candidates.add(`${r.project_id} ${r.image_url}`);
    }
  } catch {
    /* table not migrated yet (dry run before 037): nothing recorded */
  }
  return { stored: new Set(stored.map((r) => String(r.source_url))), candidates };
}
