import "server-only";
import type { ResultSetHeader, RowDataPacket } from "@/lib/pg-compat";
import { pool } from "../db";
import type { DecodedImage } from "../assets/decode";
import { sha256, storeAsset } from "../assets/store";
import { putFile } from "../storage";
import { OWNER_PHOTO_ATTESTATION, type CandidateStatus, type Draft, type Refusal } from "./types";

/**
 * Writes for --apply runs (never used by a dry run):
 *  - official_builder images reuse src/lib/assets/store.ts storeAsset (same storage keys, SHA-256 de-duplication);
 *    developer-website ones are then approved for display with the owner's attestation, like the existing 240.
 *  - open-licence images get their own media_assets row with rights 'link_only' (is_public stays 0) plus licence,
 *    attribution and licence URL; approval in Admin → Media sources switches rights to cc_licence / public_domain.
 */

export async function startRun(args: unknown, actorId: number | null): Promise<number> {
  const [r] = await pool().query<ResultSetHeader>("INSERT INTO media_source_runs (actor_id, args_json) VALUES (?, ?)", [actorId, JSON.stringify(args)]);
  return r.insertId;
}

export async function finishRun(runId: number, summary: unknown): Promise<void> {
  await pool().query("UPDATE media_source_runs SET finished_at = UTC_TIMESTAMP(), summary_json = ? WHERE id = ?", [JSON.stringify(summary), runId]);
}

async function storeOpenAsset(d: Draft, image: DecodedImage, phash: string): Promise<{ mediaId: number; created: boolean }> {
  const sha = sha256(image.body);
  const [[existing]] = await pool().query<RowDataPacket[]>("SELECT id FROM media_assets WHERE sha256 = ?", [sha]);
  if (existing) return { mediaId: Number(existing.id), created: false };
  const key = `assets/project-images/${sha.slice(0, 2)}/${sha}.${image.ext}`;
  await putFile(key, image.body, image.mime);
  try {
    const [res] = await pool().query<ResultSetHeader>(
      `INSERT INTO media_assets
         (kind, asset_type, developer_id, storage_key, mime, width, height, bytes, sha256, rights, rights_holder, licence, permission_evidence_url,
          attribution, source_name, source_url, source_page_url, phash, is_primary, display_approved, review_status, fetched_at)
       VALUES ('image', ?, NULL, ?, ?, ?, ?, ?, ?, 'link_only', ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 'pending', UTC_TIMESTAMP())`,
      [
        d.assetType, key, image.mime, image.width, image.height, image.body.length, sha, d.rightsHolder.slice(0, 300), d.licence?.slice(0, 200) ?? null,
        d.licenceUrl?.slice(0, 1000) ?? null, d.attribution.slice(0, 500), d.sourceName.slice(0, 200), d.imageUrl.slice(0, 1000), d.pageUrl?.slice(0, 1000) ?? null, phash,
      ],
    );
    return { mediaId: res.insertId, created: true };
  } catch (e) {
    const [[again]] = await pool().query<RowDataPacket[]>("SELECT id FROM media_assets WHERE sha256 = ?", [sha]);
    if (again) return { mediaId: Number(again.id), created: false };
    throw e;
  }
}

/** Store the file + media row, link it to the project, publish developer-site images with the owner's attestation. */
export async function storeDraft(d: Draft, image: DecodedImage, phash: string): Promise<{ mediaId: number; created: boolean; published: boolean }> {
  const stored =
    d.proposedRights === "official_builder"
      ? await storeAsset({
          image, phash, kind: d.assetType === "floor_plan" ? "floor_plan" : "image", assetType: d.assetType, developerId: d.developerId,
          rightsHolder: d.rightsHolder, sourceName: d.sourceName, sourceUrl: d.imageUrl, pageUrl: d.pageUrl ?? d.imageUrl,
        })
      : await storeOpenAsset(d, image, phash);
  await pool().query("INSERT IGNORE INTO project_media (project_id, media_id, role, sort) VALUES (?, ?, ?, 110)", [d.projectId, stored.mediaId, d.assetType]);
  let published = false;
  if (d.publishDirect && d.proposedRights === "official_builder") {
    // Only a still-pending row: an editor's earlier rejection is never overridden.
    const [r] = await pool().query<ResultSetHeader>(
      `UPDATE media_assets SET display_approved = 1, review_status = 'approved', reviewed_at = UTC_TIMESTAMP(), review_note = ?
        WHERE id = ? AND review_status = 'pending' AND rights = 'official_builder'`,
      [OWNER_PHOTO_ATTESTATION, stored.mediaId],
    );
    published = r.affectedRows > 0;
  }
  return { ...stored, published };
}

export type CandidateRow = {
  status: CandidateStatus;
  reason?: string | null;
  mediaId?: number | null;
  duplicateOf?: number | null;
  width?: number | null;
  height?: number | null;
  sha?: string | null;
  phash?: string | null;
  reviewNote?: string | null;
};

/** Upsert one candidate row (unique per project + image URL). A reviewed row's decision is never overwritten. */
export async function recordCandidate(d: Draft, row: CandidateRow, runId: number): Promise<void> {
  await pool().query(
    `INSERT INTO media_source_candidates
       (project_id, source, match_basis, match_ref, match_confidence, image_url, page_url, title, licence, licence_url, author, attribution,
        proposed_rights, status, status_reason, media_id, duplicate_of, width, height, sha256, phash, run_id, reviewed_at, review_note)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, IF(? = 'approved', UTC_TIMESTAMP(), NULL), ?)
     ON DUPLICATE KEY UPDATE
       status = IF(reviewed_by IS NULL AND status NOT IN ('approved','rejected'), VALUES(status), status),
       status_reason = IF(reviewed_by IS NULL AND status NOT IN ('approved','rejected'), VALUES(status_reason), status_reason),
       media_id = COALESCE(media_id, VALUES(media_id)), run_id = VALUES(run_id) /*conflict: project_id, url_hash*/`,
    [
      d.projectId, d.source, d.matchBasis.slice(0, 60), d.matchRef?.slice(0, 1000) ?? null, d.matchConfidence, d.imageUrl.slice(0, 1000), d.pageUrl?.slice(0, 1000) ?? null,
      d.title?.slice(0, 300) ?? null, d.licence?.slice(0, 200) ?? null, d.licenceUrl?.slice(0, 500) ?? null, d.author?.slice(0, 300) ?? null, d.attribution.slice(0, 500),
      d.proposedRights, row.status, row.reason?.slice(0, 500) ?? null, row.mediaId ?? null, row.duplicateOf ?? null, row.width ?? null, row.height ?? null,
      row.sha ?? null, row.phash ?? null, runId, row.status, row.reviewNote ?? null,
    ],
  );
}

/** A refusal with an image URL is kept as 'skipped' so the review page shows why it was not queued. */
export async function recordRefusal(r: Refusal, runId: number): Promise<void> {
  if (!r.imageUrl) return;
  await pool().query(
    `INSERT INTO media_source_candidates (project_id, source, match_basis, match_ref, image_url, page_url, attribution, proposed_rights, status, status_reason, run_id)
     VALUES (?, ?, ?, ?, ?, ?, '', ?, 'skipped', ?, ?)
     ON DUPLICATE KEY UPDATE status_reason = IF(status = 'skipped', VALUES(status_reason), status_reason), run_id = VALUES(run_id) /*conflict: project_id, url_hash*/`,
    [
      r.projectId, r.source, r.matchBasis.slice(0, 60), r.matchRef?.slice(0, 1000) ?? null, r.imageUrl.slice(0, 1000), r.pageUrl?.slice(0, 1000) ?? null,
      r.source === "wikimedia_commons" || r.source === "openverse" || r.source === "mapillary" ? "cc_licence" : "official_builder", r.reason.slice(0, 500), runId,
    ],
  );
}
