import "server-only";
import { createHash } from "node:crypto";
import type { ResultSetHeader, RowDataPacket } from "@/lib/pg-compat";
import { pool } from "../db";
import { putFile } from "../storage";
import type { DecodedImage } from "./decode";

/**
 * Persistence for Agent G: stored files + media_assets rows, the per-URL fetch log, and pipeline_jobs outcomes.
 * Everything stored here is official_builder and NOT displayed (display_approved = 0) until an editor approves it.
 */

export type FetchDecision =
  | "stored" | "duplicate" | "skipped_small" | "skipped_people" | "skipped_stock" | "skipped_icon" | "skipped_type"
  | "skipped_robots" | "policy_excluded" | "failed" | "not_found" | "not_chosen";

export type FetchLogEntry = {
  runKind: "logo" | "project_images";
  siteId?: number | null;
  developerId?: number | null;
  projectId?: number | null;
  pageUrl?: string | null;
  imageUrl?: string | null;
  decision: FetchDecision;
  reason?: string | null;
  mediaId?: number | null;
};

export async function logFetch(e: FetchLogEntry): Promise<void> {
  await pool().query(
    `INSERT INTO asset_fetch_log (run_kind, site_id, developer_id, project_id, page_url, image_url, decision, reason, media_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      e.runKind, e.siteId ?? null, e.developerId ?? null, e.projectId ?? null, e.pageUrl?.slice(0, 1000) ?? null, e.imageUrl?.slice(0, 1000) ?? null,
      e.decision, e.reason?.slice(0, 500) ?? null, e.mediaId ?? null,
    ],
  );
}

export function sha256(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex");
}

export const nowSql = () => new Date().toISOString().slice(0, 19).replace("T", " ");

export type StoreInput = {
  image: DecodedImage;
  phash: string;
  kind: "logo" | "image" | "floor_plan";
  assetType: "logo" | "elevation" | "amenity" | "floor_plan" | "layout_plan" | "site_photo" | "location_map" | "other";
  developerId: number | null;
  rightsHolder: string;
  sourceName: string;
  sourceUrl: string;
  pageUrl: string;
};

/**
 * Store the file (content-addressed key: the full SHA-256 is not guessable from a project id) and insert the
 * media_assets row. An identical file (same SHA-256) already stored is reused instead.
 */
export async function storeAsset(s: StoreInput): Promise<{ mediaId: number; created: boolean }> {
  const sha = sha256(s.image.body);
  const [[existing]] = await pool().query<RowDataPacket[]>("SELECT id FROM media_assets WHERE sha256 = ?", [sha]);
  if (existing) return { mediaId: Number(existing.id), created: false };
  const folder = s.kind === "logo" ? "logos" : "project-images";
  const key = `assets/${folder}/${sha.slice(0, 2)}/${sha}.${s.image.ext}`;
  await putFile(key, s.image.body, s.image.mime);
  try {
    const [res] = await pool().query<ResultSetHeader>(
      `INSERT INTO media_assets
         (kind, asset_type, developer_id, storage_key, mime, width, height, bytes, sha256, rights, rights_holder, attribution,
          source_name, source_url, source_page_url, phash, is_primary, display_approved, review_status, fetched_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'official_builder', ?, ?, ?, ?, ?, ?, 0, 0, 'pending', UTC_TIMESTAMP())`,
      [
        s.kind, s.assetType, s.developerId, key, s.image.mime, s.image.width, s.image.height, s.image.body.length, sha,
        s.rightsHolder.slice(0, 300), `© ${s.rightsHolder}`.slice(0, 500), s.sourceName.slice(0, 200), s.sourceUrl.slice(0, 1000),
        s.pageUrl.slice(0, 1000), s.phash,
      ],
    );
    return { mediaId: res.insertId, created: true };
  } catch (e) {
    // A concurrent run stored the same bytes first.
    const [[again]] = await pool().query<RowDataPacket[]>("SELECT id FROM media_assets WHERE sha256 = ?", [sha]);
    if (again) return { mediaId: Number(again.id), created: false };
    throw e;
  }
}

/** Upsert the Agent G outcome for one promoter / project in pipeline_jobs (phase 5), with the sources checked. */
export async function recordJob(
  entityType: "promoter" | "rera",
  entityId: string,
  source: "developer_site_logo" | "developer_site_images",
  status: "done" | "partial" | "not_found" | "failed",
  result: unknown,
): Promise<void> {
  await pool().query(
    `INSERT INTO pipeline_jobs (phase, agent, entity_type, entity_id, source, status, attempts, result_json, started_at, finished_at)
     VALUES (5, 'G', ?, ?, ?, ?, 1, ?, UTC_TIMESTAMP(), UTC_TIMESTAMP())
     ON DUPLICATE KEY UPDATE status = VALUES(status), attempts = attempts + 1, result_json = VALUES(result_json),
                             started_at = VALUES(started_at), finished_at = VALUES(finished_at), error_code = NULL`,
    [entityType, entityId.slice(0, 64), source, status, JSON.stringify(result)],
  );
}

/** Sources that are never automated for Agent G; listed on every outcome so a miss shows what was checked. */
export const UNAUTOMATED_SOURCES = [
  { source: "builder_social_profile", status: "not_found", note: "Official social / Google Business profile: not automatable (login, platform terms); not checked automatically." },
  { source: "listing_portals", status: "policy_excluded", note: "Portal images are never fetched (DATA_SOURCES_POLICY)." },
] as const;

export async function audit(actorId: number | null, action: string, entityType: string, entityId: string, diff: unknown) {
  await pool().query("INSERT INTO audit_log (actor_id, action, entity_type, entity_id, diff_json) VALUES (?, ?, ?, ?, ?)", [
    actorId, action, entityType, entityId, JSON.stringify(diff),
  ]);
}
