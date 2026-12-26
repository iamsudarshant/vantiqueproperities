import "server-only";
import type { PoolConnection, ResultSetHeader, RowDataPacket } from "@/lib/pg-compat";
import { pool } from "../db";
import { publicUrl } from "../storage";
import { MEDIA_SOURCES, type CandidateStatus, type MediaSource, type ProposedRights } from "./types";

/**
 * Admin → Media sources (editor): review queue for images found by scripts/images/import.ts.
 *  - Approve: open-licence images switch from rights 'link_only' to the proposed 'cc_licence' / 'public_domain'
 *    (media_assets.is_public then follows) and are approved for display; official ones (YouTube thumbnail, brochure
 *    image) are approved for display with the reviewer's permission note. Needs a note and a ticked confirmation.
 *  - Reject: never displayed (an approved open-licence image goes back to 'link_only'); kept so re-runs skip it.
 *  - Set cover: the image becomes the project's primary elevation (same rule as Admin → Assets: one primary per project).
 * Every action writes audit_log.
 */

export const CANDIDATE_STATUSES: CandidateStatus[] = ["pending", "approved", "rejected", "duplicate", "skipped", "failed"];

export type CandidateRow = {
  id: number;
  projectId: number;
  projectName: string;
  projectSlug: string;
  source: MediaSource;
  matchBasis: string;
  matchRef: string | null;
  matchConfidence: number | null;
  imageUrl: string;
  pageUrl: string | null;
  title: string | null;
  licence: string | null;
  licenceUrl: string | null;
  author: string | null;
  attribution: string | null;
  proposedRights: ProposedRights;
  status: CandidateStatus;
  statusReason: string | null;
  mediaId: number | null;
  previewUrl: string | null;
  width: number | null;
  height: number | null;
  isPublic: boolean;
  isPrimary: boolean;
  reviewer: string | null;
  reviewedAt: string | null;
  reviewNote: string | null;
  createdAt: string;
};

export type CandidateFilter = { status: CandidateStatus | "all"; source: MediaSource | "all"; project: number | null; page: number; size: number };

export function parseCandidateFilter(sp: Record<string, string | string[] | undefined>, size = 30): CandidateFilter {
  const one = (k: string) => (Array.isArray(sp[k]) ? sp[k]![0] : (sp[k] as string | undefined)) ?? "";
  const status = one("status");
  const source = one("source");
  const project = Number(one("project"));
  const page = Number(one("page"));
  return {
    status: (CANDIDATE_STATUSES as string[]).includes(status) || status === "all" ? (status as CandidateFilter["status"]) : "pending",
    source: (MEDIA_SOURCES as readonly string[]).includes(source) ? (source as MediaSource) : "all",
    project: Number.isInteger(project) && project > 0 ? project : null,
    page: Number.isInteger(page) && page > 0 ? page : 1,
    size,
  };
}

const sqlDate = (v: unknown) => (v == null ? null : v instanceof Date ? v.toISOString().slice(0, 16).replace("T", " ") : String(v).slice(0, 16));

export async function listCandidates(f: CandidateFilter): Promise<{ rows: CandidateRow[]; total: number }> {
  const where: string[] = [];
  const params: unknown[] = [];
  if (f.status !== "all") {
    where.push("c.status = ?");
    params.push(f.status);
  }
  if (f.source !== "all") {
    where.push("c.source = ?");
    params.push(f.source);
  }
  if (f.project) {
    where.push("c.project_id = ?");
    params.push(f.project);
  }
  const w = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const db = pool();
  const [[cnt]] = await db.query<RowDataPacket[]>(`SELECT COUNT(*) n FROM media_source_candidates c ${w}`, params);
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT c.*, p.name project_name, p.slug project_slug, m.storage_key, m.mime, m.is_public, m.is_primary, COALESCE(u.full_name, u.email, u.phone) reviewer_name
       FROM media_source_candidates c
       JOIN projects p ON p.id = c.project_id
       LEFT JOIN media_assets m ON m.id = c.media_id
       LEFT JOIN users u ON u.id = c.reviewed_by
       ${w}
      ORDER BY c.match_confidence DESC, c.id DESC
      LIMIT ? OFFSET ?`,
    [...params, f.size, (f.page - 1) * f.size],
  );
  return {
    total: Number(cnt?.n ?? 0),
    rows: rows.map((r) => ({
      id: Number(r.id), projectId: Number(r.project_id), projectName: String(r.project_name), projectSlug: String(r.project_slug), source: r.source as MediaSource,
      matchBasis: String(r.match_basis), matchRef: (r.match_ref as string | null) ?? null, matchConfidence: r.match_confidence == null ? null : Number(r.match_confidence),
      imageUrl: String(r.image_url), pageUrl: (r.page_url as string | null) ?? null, title: (r.title as string | null) ?? null, licence: (r.licence as string | null) ?? null,
      licenceUrl: (r.licence_url as string | null) ?? null, author: (r.author as string | null) ?? null, attribution: (r.attribution as string | null) || null,
      proposedRights: r.proposed_rights as ProposedRights, status: r.status as CandidateStatus, statusReason: (r.status_reason as string | null) ?? null,
      mediaId: r.media_id == null ? null : Number(r.media_id),
      previewUrl: r.storage_key && String(r.mime ?? "").startsWith("image/") ? publicUrl(String(r.storage_key)) : null,
      width: r.width == null ? null : Number(r.width), height: r.height == null ? null : Number(r.height), isPublic: Number(r.is_public) === 1,
      isPrimary: Number(r.is_primary) === 1, reviewer: (r.reviewer_name as string | null) ?? null, reviewedAt: sqlDate(r.reviewed_at),
      reviewNote: (r.review_note as string | null) ?? null, createdAt: sqlDate(r.created_at) ?? "",
    })),
  };
}

export async function candidateCounts(): Promise<{ byStatus: Record<string, number>; bySource: Record<string, Record<string, number>> }> {
  const [rows] = await pool().query<RowDataPacket[]>("SELECT source, status, COUNT(*) n FROM media_source_candidates GROUP BY source, status");
  const byStatus: Record<string, number> = {};
  const bySource: Record<string, Record<string, number>> = {};
  for (const r of rows) {
    const n = Number(r.n);
    byStatus[String(r.status)] = (byStatus[String(r.status)] ?? 0) + n;
    (bySource[String(r.source)] ??= {})[String(r.status)] = n;
  }
  byStatus.all = Object.values(byStatus).reduce((a, b) => a + b, 0);
  return { byStatus, bySource };
}

export type RunRow = { id: number; startedAt: string; finishedAt: string | null; summary: Record<string, unknown> | null };

export async function recentRuns(limit = 8): Promise<RunRow[]> {
  const [rows] = await pool().query<RowDataPacket[]>("SELECT id, started_at, finished_at, summary_json FROM media_source_runs ORDER BY id DESC LIMIT ?", [limit]);
  return rows.map((r) => {
    let summary: Record<string, unknown> | null = null;
    try {
      summary = r.summary_json ? (JSON.parse(String(r.summary_json)) as Record<string, unknown>) : null;
    } catch {
      summary = null;
    }
    return { id: Number(r.id), startedAt: sqlDate(r.started_at) ?? "", finishedAt: sqlDate(r.finished_at), summary };
  });
}

/** media_source_candidates exists (migration 037 applied)? The page shows setup steps otherwise. */
export async function queueReady(): Promise<boolean> {
  try {
    await pool().query("SELECT 1 FROM media_source_candidates LIMIT 1");
    return true;
  } catch {
    return false;
  }
}

async function inTx<T>(fn: (conn: PoolConnection) => Promise<T>): Promise<T> {
  const conn = await pool().getConnection();
  try {
    await conn.beginTransaction();
    const out = await fn(conn);
    await conn.commit();
    return out;
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
}

async function lockCandidate(conn: PoolConnection, id: number) {
  const [[c]] = await conn.query<RowDataPacket[]>(
    `SELECT c.id, c.project_id, c.status, c.proposed_rights, c.media_id, c.licence, c.attribution, m.rights, m.kind, m.asset_type, m.review_status
       FROM media_source_candidates c LEFT JOIN media_assets m ON m.id = c.media_id WHERE c.id = ? FOR UPDATE`,
    [id],
  );
  if (!c) throw new Error("Candidate not found.");
  return c;
}

async function audit(conn: PoolConnection, userId: number, action: string, id: number, diff: unknown) {
  await conn.query("INSERT INTO audit_log (actor_id, action, entity_type, entity_id, diff_json) VALUES (?, ?, 'media_source_candidate', ?, ?)", [
    userId, action, String(id), JSON.stringify(diff),
  ]);
}

/** Approve for public display (note + confirmation required, like Admin → Assets). */
export async function approveCandidate(id: number, note: string, confirmed: boolean, userId: number): Promise<string> {
  const n = note.trim();
  if (!confirmed) throw new Error("Tick the confirmation that the licence or permission allows republishing.");
  if (n.length < 10) throw new Error("Describe the licence check or permission (at least 10 characters).");
  return inTx(async (conn) => {
    const c = await lockCandidate(conn, id);
    if (!c.media_id) throw new Error("This candidate has no stored file (it was not downloaded). Re-run the importer with --apply.");
    if (!["pending", "rejected"].includes(String(c.status))) throw new Error(`Only pending or rejected candidates can be approved (this one is ${c.status}).`);
    const proposed = String(c.proposed_rights) as ProposedRights;
    const allowedFrom = proposed === "official_builder" ? ["official_builder"] : ["link_only", proposed];
    if (!allowedFrom.includes(String(c.rights))) throw new Error(`The stored asset has rights “${String(c.rights).replace(/_/g, " ")}”; review it in Admin → Assets instead.`);
    await conn.query(
      `UPDATE media_assets SET rights = ?, licence = COALESCE(?, licence), display_approved = 1, review_status = 'approved',
              reviewed_by = ?, reviewed_at = UTC_TIMESTAMP(), review_note = ? WHERE id = ?`,
      [proposed, c.licence ?? null, userId, n.slice(0, 500), c.media_id],
    );
    await conn.query("UPDATE media_source_candidates SET status = 'approved', reviewed_by = ?, reviewed_at = UTC_TIMESTAMP(), review_note = ? WHERE id = ?", [userId, n.slice(0, 500), id]);
    await audit(conn, userId, "media_source.approve", id, { mediaId: Number(c.media_id), rights: { from: c.rights, to: proposed }, note: n.slice(0, 500) });
    return `Approved: asset #${c.media_id} is now public (${proposed.replace(/_/g, " ")}) with its attribution.`;
  });
}

export async function rejectCandidate(id: number, note: string, userId: number): Promise<string> {
  return inTx(async (conn) => {
    const c = await lockCandidate(conn, id);
    if (c.media_id) {
      const back = ["cc_licence", "public_domain"].includes(String(c.rights)) ? "link_only" : String(c.rights);
      await conn.query(
        `UPDATE media_assets SET rights = ?, display_approved = 0, is_primary = 0, review_status = 'rejected', reviewed_by = ?, reviewed_at = UTC_TIMESTAMP(), review_note = ? WHERE id = ?`,
        [back, userId, note.trim().slice(0, 500) || null, c.media_id],
      );
    }
    await conn.query("UPDATE media_source_candidates SET status = 'rejected', reviewed_by = ?, reviewed_at = UTC_TIMESTAMP(), review_note = ? WHERE id = ?", [
      userId, note.trim().slice(0, 500) || null, id,
    ]);
    await audit(conn, userId, "media_source.reject", id, { mediaId: c.media_id == null ? null : Number(c.media_id), before: { status: c.status, rights: c.rights } });
    return "Rejected: not displayed, and later runs will not queue it again.";
  });
}

/** Make an approved image the project's cover: it becomes the primary elevation (one primary per project). */
export async function setCover(id: number, userId: number): Promise<string> {
  return inTx(async (conn) => {
    const c = await lockCandidate(conn, id);
    if (!c.media_id || c.status !== "approved") throw new Error("Approve the image first; only a public image can be the cover.");
    if (c.kind !== "image") throw new Error("Only a photo can be the cover.");
    const pid = Number(c.project_id);
    await conn.query("UPDATE media_assets SET asset_type = 'elevation' WHERE id = ?", [c.media_id]);
    await conn.query("UPDATE project_media SET role = 'elevation' WHERE media_id = ? AND project_id = ? AND role <> 'video'", [c.media_id, pid]);
    const [res] = await conn.query<ResultSetHeader>(
      "UPDATE media_assets SET is_primary = 0 WHERE id <> ? AND is_primary = 1 AND id IN (SELECT media_id FROM project_media WHERE project_id = ?)",
      [c.media_id, pid],
    );
    await conn.query("UPDATE media_assets SET is_primary = 1 WHERE id = ?", [c.media_id]);
    await audit(conn, userId, "media_source.set_cover", id, { mediaId: Number(c.media_id), projectId: pid, previousPrimaryCleared: res.affectedRows, typeBefore: c.asset_type });
    return "Cover set: this image is now the project's primary image.";
  });
}

/** Undo a decision: back to pending (not displayed; open-licence rights back to link_only). */
export async function resetCandidate(id: number, userId: number): Promise<string> {
  return inTx(async (conn) => {
    const c = await lockCandidate(conn, id);
    if (!["approved", "rejected"].includes(String(c.status))) throw new Error("Only approved or rejected candidates can be reset.");
    if (c.media_id) {
      const back = ["cc_licence", "public_domain"].includes(String(c.rights)) ? "link_only" : String(c.rights);
      await conn.query(
        "UPDATE media_assets SET rights = ?, display_approved = 0, is_primary = 0, review_status = 'pending', reviewed_by = ?, reviewed_at = UTC_TIMESTAMP(), review_note = NULL WHERE id = ?",
        [back, userId, c.media_id],
      );
    }
    await conn.query("UPDATE media_source_candidates SET status = 'pending', reviewed_by = ?, reviewed_at = UTC_TIMESTAMP(), review_note = NULL WHERE id = ?", [userId, id]);
    await audit(conn, userId, "media_source.reset", id, { before: { status: c.status, rights: c.rights } });
    return "Back to pending; not displayed.";
  });
}
