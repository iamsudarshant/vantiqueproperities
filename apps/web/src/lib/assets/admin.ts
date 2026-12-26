import "server-only";
import type { PoolConnection, RowDataPacket } from "@/lib/pg-compat";
import { Where } from "../admin-filters";
import { pool, query } from "../db";
import { deleteFile, publicUrl } from "../storage";

/**
 * Editor review of media assets (Admin → Assets): approve for display, reject, delete, set primary, change type.
 * Display approval is only possible for official_builder / official_regulatory assets and needs a note that
 * confirms permission or terms allow republishing; is_public (generated column) then follows automatically.
 */

export const ASSET_TYPES = ["logo", "elevation", "amenity", "floor_plan", "layout_plan", "brochure", "site_photo", "location_map", "other"] as const;
export type AssetType = (typeof ASSET_TYPES)[number];
export const REVIEW_STATUSES = ["pending", "approved", "rejected"] as const;
export type ReviewStatus = (typeof REVIEW_STATUSES)[number];
export const APPROVABLE_RIGHTS = ["official_builder", "official_regulatory"] as const;

export type AssetRow = {
  id: number;
  kind: string;
  assetType: AssetType | null;
  url: string | null;
  mime: string | null;
  width: number | null;
  height: number | null;
  rights: string;
  rightsHolder: string | null;
  sourceName: string | null;
  sourceUrl: string | null;
  sourcePageUrl: string | null;
  phash: string | null;
  isPrimary: boolean;
  displayApproved: boolean;
  isPublic: boolean;
  reviewStatus: ReviewStatus;
  reviewNote: string | null;
  reviewer: string | null;
  reviewedAt: string | null;
  fetchedAt: string | null;
  developerId: number | null;
  developerName: string | null;
  isDeveloperLogo: boolean;
  projects: { id: number; name: string }[];
};

/** Assets the pipeline manages: logos and anything with an asset_type or one of the pipeline rights values. */
const MANAGED = "(m.kind = 'logo' OR m.asset_type IS NOT NULL OR m.rights IN ('official_builder','official_regulatory','third_party_reference_only'))";

export type AssetFilter = {
  status: ReviewStatus | "all"; type: AssetType | null; developerId: number | null; page: number; size?: number;
  /** Optional table filters (absent = previous behaviour). */
  q?: string; rights?: string | null; from?: string | null; to?: string | null; dir?: "asc" | "desc";
};
export const ASSET_RIGHTS = ["official_builder", "official_regulatory", "third_party_reference_only"] as const;
export const ASSET_FROM = "media_assets m LEFT JOIN developers d ON d.id = m.developer_id LEFT JOIN users u ON u.id = m.reviewed_by";

/** WHERE for the asset review list; shared by the page and the bulk action. */
export function assetWhere(f: Omit<AssetFilter, "page" | "size">): Where {
  const w = new Where(MANAGED);
  if (f.status !== "all") w.add("m.review_status = ?", f.status);
  w.addIf(f.type, "m.asset_type = ?", f.type);
  w.addIf(f.developerId, "m.developer_id = ?", f.developerId);
  w.addIf(f.rights, "m.rights = ?", f.rights);
  w.search(["CAST(m.id AS CHAR)", "d.legal_name", "m.source_name", "m.rights_holder", "m.source_url", "m.source_page_url",
    "(SELECT GROUP_CONCAT(p.name) FROM project_media pm JOIN projects p ON p.id = pm.project_id WHERE pm.media_id = m.id)"], f.q ?? "");
  w.dateRange("m.fetched_at", f.from ?? null, f.to ?? null);
  return w;
}

export async function listAssets(f: AssetFilter): Promise<{ rows: AssetRow[]; total: number }> {
  const w = assetWhere(f);
  const size = f.size ?? 36;
  const [[{ n }]] = await pool().query<RowDataPacket[]>(`SELECT COUNT(*) n FROM ${ASSET_FROM} WHERE ${w.sql}`, w.params);
  const rows = await query<RowDataPacket>(
    `SELECT m.id, m.kind, m.asset_type, m.storage_key, m.external_url, m.mime, m.width, m.height, m.rights, m.rights_holder, m.source_name,
            m.source_url, m.source_page_url, m.phash, m.is_primary, m.display_approved, m.is_public, m.review_status, m.review_note,
            m.reviewed_at, m.fetched_at, m.developer_id, d.legal_name developer_name, COALESCE(u.email, u.phone) reviewer,
            EXISTS (SELECT 1 FROM developers x WHERE x.logo_asset_id = m.id) is_dev_logo
       FROM ${ASSET_FROM}
      WHERE ${w.sql}
      ORDER BY m.id ${f.dir === "asc" ? "ASC" : "DESC"} LIMIT ? OFFSET ?`,
    [...w.params, size, (Math.max(1, f.page) - 1) * size],
  );
  const ids = rows.map((r) => Number(r.id));
  const links = ids.length
    ? await query<{ media_id: number; id: number; name: string }>(
        "SELECT pm.media_id, p.id, p.name FROM project_media pm JOIN projects p ON p.id = pm.project_id WHERE pm.media_id IN (?) ORDER BY p.name",
        [ids],
      )
    : [];
  return {
    total: Number(n),
    rows: rows.map((r) => ({
      id: Number(r.id), kind: String(r.kind), assetType: (r.asset_type as AssetType | null) ?? null,
      url: r.storage_key ? publicUrl(String(r.storage_key)) : ((r.external_url as string | null) ?? null), mime: r.mime ?? null,
      width: r.width == null ? null : Number(r.width), height: r.height == null ? null : Number(r.height), rights: String(r.rights),
      rightsHolder: r.rights_holder ?? null, sourceName: r.source_name ?? null, sourceUrl: r.source_url ?? null, sourcePageUrl: r.source_page_url ?? null,
      phash: r.phash ?? null, isPrimary: Number(r.is_primary) === 1, displayApproved: Number(r.display_approved) === 1, isPublic: Number(r.is_public) === 1,
      reviewStatus: r.review_status as ReviewStatus, reviewNote: r.review_note ?? null, reviewer: r.reviewer ?? null, reviewedAt: r.reviewed_at ?? null,
      fetchedAt: r.fetched_at ?? null, developerId: r.developer_id == null ? null : Number(r.developer_id), developerName: r.developer_name ?? null,
      isDeveloperLogo: Number(r.is_dev_logo) === 1,
      projects: links.filter((l) => Number(l.media_id) === Number(r.id)).map((l) => ({ id: Number(l.id), name: l.name })),
    })),
  };
}

export async function assetCounts(): Promise<Record<string, number>> {
  const rows = await query<{ review_status: string; n: number }>(`SELECT m.review_status, COUNT(*) n FROM media_assets m WHERE ${MANAGED} GROUP BY m.review_status`);
  const out: Record<string, number> = {};
  for (const r of rows) out[r.review_status] = Number(r.n);
  out.all = Object.values(out).reduce((a, b) => a + b, 0);
  return out;
}

/** Developers that own at least one managed asset (filter options). */
export async function assetDevelopers(): Promise<{ id: number; name: string }[]> {
  const rows = await query<{ id: number; legal_name: string }>(
    `SELECT DISTINCT d.id, d.legal_name FROM media_assets m JOIN developers d ON d.id = m.developer_id WHERE ${MANAGED} ORDER BY d.legal_name LIMIT 500`,
  );
  return rows.map((r) => ({ id: Number(r.id), name: r.legal_name }));
}

export type DeveloperLogoRow = {
  developerId: number;
  name: string;
  siteId: number;
  siteLabel: string;
  siteUrl: string;
  logo: { id: number; url: string | null; reviewStatus: string; displayApproved: boolean; width: number | null; height: number | null } | null;
  lastRun: { status: string; finishedAt: string | null; note: string | null } | null;
};

/** Logo status for every promoter entity linked to an approved official site, plus overall coverage. */
export async function developerLogos(): Promise<{ rows: DeveloperLogoRow[]; companyPromoters: number; companyWithLogo: number }> {
  const rows = await query<RowDataPacket>(
    `SELECT d.id, d.legal_name, s.id site_id, s.label, s.url, d.logo_asset_id, m.storage_key, m.review_status, m.display_approved, m.width, m.height,
            j.status job_status, j.finished_at, JSON_VALUE(j.result_json, '$.sources_checked[0].note') job_note
       FROM developer_site_entities e
       JOIN developer_sites s ON s.id = e.site_id AND s.status = 'approved'
       JOIN developers d ON d.id = e.developer_id
       LEFT JOIN media_assets m ON m.id = d.logo_asset_id
       LEFT JOIN pipeline_jobs j ON j.phase = 5 AND j.source = 'developer_site_logo' AND j.entity_type = 'promoter' AND j.entity_id = CAST(d.id AS CHAR)
      ORDER BY d.legal_name LIMIT 500`,
  );
  const [[cov]] = await pool().query<RowDataPacket[]>(
    `SELECT COUNT(*) n, SUM(logo_asset_id IS NOT NULL) with_logo FROM developers
      WHERE promoter_type IN ('company','llp') OR (promoter_type IS NULL AND legal_name REGEXP '(PRIVATE LIMITED|PVT.? ?LTD|LIMITED|LLP)')`,
  );
  return {
    companyPromoters: Number(cov?.n ?? 0),
    companyWithLogo: Number(cov?.with_logo ?? 0),
    rows: rows.map((r) => ({
      developerId: Number(r.id), name: String(r.legal_name), siteId: Number(r.site_id), siteLabel: String(r.label), siteUrl: String(r.url),
      logo: r.logo_asset_id == null ? null : {
        id: Number(r.logo_asset_id), url: r.storage_key ? publicUrl(String(r.storage_key)) : null, reviewStatus: String(r.review_status ?? "missing"),
        displayApproved: Number(r.display_approved) === 1, width: r.width == null ? null : Number(r.width), height: r.height == null ? null : Number(r.height),
      },
      lastRun: r.job_status ? { status: String(r.job_status), finishedAt: r.finished_at ?? null, note: r.job_note ?? null } : null,
    })),
  };
}

export type SkipRow = { id: number; runKind: string; decision: string; reason: string | null; imageUrl: string | null; pageUrl: string | null; projectName: string | null; createdAt: string };

export async function recentFetchLog(limit = 40): Promise<{ rows: SkipRow[]; counts: Record<string, number> }> {
  const rows = await query<RowDataPacket>(
    `SELECT l.id, l.run_kind, l.decision, l.reason, l.image_url, l.page_url, p.name project_name, l.created_at
       FROM asset_fetch_log l LEFT JOIN projects p ON p.id = l.project_id ORDER BY l.id DESC LIMIT ?`,
    [limit],
  );
  const counts = await query<{ decision: string; n: number }>("SELECT decision, COUNT(*) n FROM asset_fetch_log GROUP BY decision");
  return {
    rows: rows.map((r) => ({
      id: Number(r.id), runKind: String(r.run_kind), decision: String(r.decision), reason: r.reason ?? null, imageUrl: r.image_url ?? null,
      pageUrl: r.page_url ?? null, projectName: r.project_name ?? null, createdAt: String(r.created_at),
    })),
    counts: Object.fromEntries(counts.map((c) => [c.decision, Number(c.n)])),
  };
}

/* ---------- Mutations (callers check the role) ---------- */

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

async function audit(conn: PoolConnection, userId: number, action: string, id: number, diff: unknown) {
  await conn.query("INSERT INTO audit_log (actor_id, action, entity_type, entity_id, diff_json) VALUES (?, ?, 'media', ?, ?)", [userId, action, String(id), JSON.stringify(diff)]);
}

async function lockAsset(conn: PoolConnection, id: number) {
  const [[m]] = await conn.query<RowDataPacket[]>(
    "SELECT id, kind, asset_type, rights, display_approved, review_status, is_primary, storage_key FROM media_assets WHERE id = ? FOR UPDATE",
    [id],
  );
  if (!m) throw new Error("Asset not found.");
  return m;
}

/** Approve for public display. Requires a note confirming that permission or the site's terms allow republishing. */
export async function approveDisplay(id: number, note: string, confirmed: boolean, userId: number): Promise<string> {
  const n = note.trim();
  if (!confirmed) throw new Error("Tick the confirmation that permission or the source's terms allow republishing.");
  if (n.length < 10) throw new Error("Describe the permission or terms that allow republishing (at least 10 characters).");
  return inTx(async (conn) => {
    const m = await lockAsset(conn, id);
    if (!(APPROVABLE_RIGHTS as readonly string[]).includes(String(m.rights))) {
      throw new Error(`Only official builder or MahaRERA assets can be approved here (this one is “${String(m.rights).replace(/_/g, " ")}”).`);
    }
    await conn.query(
      "UPDATE media_assets SET display_approved = 1, review_status = 'approved', reviewed_by = ?, reviewed_at = UTC_TIMESTAMP(), review_note = ? WHERE id = ?",
      [userId, n.slice(0, 500), id],
    );
    await audit(conn, userId, "asset.approve_display", id, { rights: m.rights, note: n.slice(0, 500), before: { display_approved: Number(m.display_approved), review_status: m.review_status } });
    return "Approved for display. It is now public wherever it is linked.";
  });
}

/** Reject: never displayed, never re-assigned as a logo or primary; the file is kept so re-runs do not re-add it. */
export async function rejectAsset(id: number, note: string, userId: number): Promise<string> {
  return inTx(async (conn) => {
    const m = await lockAsset(conn, id);
    await conn.query(
      "UPDATE media_assets SET display_approved = 0, is_primary = 0, review_status = 'rejected', reviewed_by = ?, reviewed_at = UTC_TIMESTAMP(), review_note = ? WHERE id = ?",
      [userId, note.trim().slice(0, 500) || null, id],
    );
    const [res] = await conn.query<import("@/lib/pg-compat").ResultSetHeader>("UPDATE developers SET logo_asset_id = NULL WHERE logo_asset_id = ?", [id]);
    await audit(conn, userId, "asset.reject", id, { note: note.trim().slice(0, 500), before: { review_status: m.review_status, display_approved: Number(m.display_approved) }, logosCleared: res.affectedRows });
    return res.affectedRows ? "Rejected and removed as the developer logo." : "Rejected.";
  });
}

/** Undo a decision: back to pending, not displayed. */
export async function resetReview(id: number, userId: number): Promise<string> {
  return inTx(async (conn) => {
    const m = await lockAsset(conn, id);
    await conn.query("UPDATE media_assets SET display_approved = 0, review_status = 'pending', reviewed_by = ?, reviewed_at = UTC_TIMESTAMP(), review_note = NULL WHERE id = ?", [userId, id]);
    await audit(conn, userId, "asset.reset_review", id, { before: { review_status: m.review_status, display_approved: Number(m.display_approved) } });
    return "Back to pending; not displayed.";
  });
}

/** Delete the row and the stored file. A later run may fetch it again: reject instead to keep it out. */
export async function deleteAsset(id: number, userId: number): Promise<string> {
  const key = await inTx(async (conn) => {
    const m = await lockAsset(conn, id);
    await conn.query("UPDATE developers SET logo_asset_id = NULL WHERE logo_asset_id = ?", [id]);
    await conn.query("UPDATE asset_fetch_log SET media_id = NULL WHERE media_id = ?", [id]);
    await conn.query("DELETE FROM media_assets WHERE id = ?", [id]);
    await audit(conn, userId, "asset.delete", id, { kind: m.kind, asset_type: m.asset_type, rights: m.rights, storage_key: m.storage_key });
    return m.storage_key ? String(m.storage_key) : null;
  });
  if (key) await deleteFile(key);
  return "Deleted.";
}

export async function setAssetType(id: number, type: string, userId: number): Promise<string> {
  if (!(ASSET_TYPES as readonly string[]).includes(type)) throw new Error("Unknown asset type.");
  return inTx(async (conn) => {
    const m = await lockAsset(conn, id);
    if (m.kind === "logo" && type !== "logo") throw new Error("A logo stays a logo; delete or reject it instead.");
    if (m.kind !== "logo" && type === "logo") throw new Error("Project images cannot become logos.");
    const kind = m.kind === "image" || m.kind === "floor_plan" ? (type === "floor_plan" ? "floor_plan" : "image") : m.kind;
    const unprimary = type !== "elevation" && Number(m.is_primary) === 1;
    await conn.query("UPDATE media_assets SET asset_type = ?, kind = ?, is_primary = IF(?, 0, is_primary) WHERE id = ?", [type, kind, unprimary ? 1 : 0, id]);
    await conn.query("UPDATE project_media SET role = ? WHERE media_id = ? AND role <> 'video'", [type, id]);
    await audit(conn, userId, "asset.set_type", id, { from: m.asset_type, to: type, primaryCleared: unprimary });
    return `Type set to ${type.replace(/_/g, " ")}${unprimary ? "; it is no longer the primary image" : ""}.`;
  });
}

/** Make this elevation the primary image of every project it is linked to (one primary per project). */
export async function setPrimary(id: number, userId: number): Promise<string> {
  return inTx(async (conn) => {
    const m = await lockAsset(conn, id);
    if (m.asset_type !== "elevation") throw new Error("Only an elevation can be the primary image. Change its type first.");
    if (m.review_status === "rejected") throw new Error("A rejected image cannot be primary.");
    const [projects] = await conn.query<RowDataPacket[]>("SELECT project_id FROM project_media WHERE media_id = ?", [id]);
    if (!projects.length) throw new Error("This image is not linked to a project.");
    const pids = projects.map((p) => Number(p.project_id));
    await conn.query(
      `UPDATE media_assets SET is_primary = 0 WHERE id <> ? AND id IN (SELECT media_id FROM project_media WHERE project_id IN (?))`,
      [id, pids],
    );
    await conn.query("UPDATE media_assets SET is_primary = 1 WHERE id = ?", [id]);
    await audit(conn, userId, "asset.set_primary", id, { projects: pids });
    return `Primary image for ${pids.length} project(s).`;
  });
}
