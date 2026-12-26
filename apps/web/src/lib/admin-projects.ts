import "server-only";
import { checkPrices } from "./field/money";
import { createHash } from "node:crypto";
import type { PoolConnection, ResultSetHeader, RowDataPacket } from "@/lib/pg-compat";
import { pool, query } from "./db";
import { recomputeProjects } from "./importer/run";
import { imageSize, PUBLIC_RIGHTS, sniffType, youtubeId, type Rights } from "./media";
import { deleteFile, publicUrl, putFile } from "./storage";
import { ADMIN_EDIT_SOURCE_TYPE } from "./dd/merge-pure";
import { ADMIN_EDIT_SOURCE_NAME } from "./dd/source-label";
import { scrub } from "./dd/source-record";
import { configBedrooms, configLabel, sortUnits, validateConfig, type StructuredConfig } from "./field/config-types";
import { INTERNAL_DOC_ROLES } from "./field/media-types";

async function inTx<T>(fn: (c: PoolConnection) => Promise<T>): Promise<T> {
  const conn = await pool().getConnection();
  try {
    await conn.beginTransaction();
    const r = await fn(conn);
    await conn.commit();
    return r;
  } catch (e) {
    await conn.rollback().catch(() => {});
    throw e;
  } finally {
    conn.release();
  }
}

async function adminSourceId(conn: PoolConnection): Promise<number> {
  const [[s]] = await conn.query<RowDataPacket[]>("SELECT id FROM sources WHERE code = 'admin_entry'");
  return Number(s.id);
}

async function audit(conn: PoolConnection, userId: number, action: string, entityType: string, entityId: string, diff: unknown) {
  await conn.query("INSERT INTO audit_log (actor_id, action, entity_type, entity_id, diff_json) VALUES (?, ?, ?, ?, ?)", [
    userId, action, entityType, entityId, JSON.stringify(diff),
  ]);
}

export async function searchProjectsAdmin(q: string, page = 1, opts: { staffAdded?: boolean } = {}) {
  const size = 50;
  const params: unknown[] = [];
  let where = opts.staffAdded ? "p.seed_rera_id IS NULL AND NOT EXISTS (SELECT 1 FROM rera_registrations r0 WHERE r0.project_id = p.id)" : "1=1";
  const t = q.trim();
  if (t) {
    where += " AND (p.name LIKE ? OR p.slug LIKE ? OR EXISTS (SELECT 1 FROM rera_registrations r WHERE r.project_id = p.id AND r.rera_id = ?))";
    const like = `%${t.replace(/[%_\\]/g, "\\$&")}%`;
    params.push(like, like, t.toUpperCase());
  }
  return query<{ id: number; name: string; slug: string; status: string; location_status: string; is_published: number; district: string | null }>(
    `SELECT p.id, p.name, p.slug, p.derived_status status, p.location_status, p.is_published, d.name district
       FROM projects p LEFT JOIN geo_areas d ON d.id = p.district_id WHERE ${where}
      ORDER BY ${opts.staffAdded ? "p.created_at DESC," : ""} p.derived_status IN ('ongoing','ongoing_extended') DESC, p.name LIMIT ? OFFSET ?`,
    [...params, size, (page - 1) * size],
  );
}

export async function getProjectAdmin(id: number) {
  const [p] = await query<{
    id: number; slug: string; name: string; address: string | null; description: string | null; is_published: number; derived_status: string;
    location_status: string; lat: string | null; lng: string | null; pincode: string | null; district: string | null; taluka: string | null;
    developer_id: number | null; developer_name: string | null; reg_count: number;
  }>(
    `SELECT p.id, p.slug, p.name, p.address, p.description, p.is_published, p.derived_status, p.location_status, p.lat, p.lng, p.pincode,
            d.name district, t.name taluka, p.developer_id, (SELECT legal_name FROM developers dv WHERE dv.id = p.developer_id) developer_name,
            (SELECT COUNT(*) FROM rera_registrations r WHERE r.project_id = p.id) reg_count
       FROM projects p LEFT JOIN geo_areas d ON d.id = p.district_id LEFT JOIN geo_areas t ON t.id = p.taluka_id WHERE p.id = ?`,
    [id],
  );
  if (!p) return null;
  const [regs, media, configs, provenance, candidates] = await Promise.all([
    query<{ rera_id: string; registered_name: string; status: string; grouping_method: string | null }>(
      "SELECT rera_id, registered_name, status, grouping_method FROM rera_registrations WHERE project_id = ? ORDER BY registration_date", [id],
    ),
    query<{ id: number; kind: string; storage_key: string | null; external_url: string | null; rights: Rights; rights_holder: string | null; attribution: string | null; is_public: number; mime: string | null; role: string }>(
      `SELECT m.id, m.kind, m.storage_key, m.external_url, m.rights, m.rights_holder, m.attribution, m.is_public, m.mime, pm.role
         FROM project_media pm JOIN media_assets m ON m.id = pm.media_id WHERE pm.project_id = ? ORDER BY pm.sort, m.id`, [id],
    ),
    query<{
      id: number; label: string; config_type: "standard" | "converted" | "jodi"; unit_type: string | null; converted_from: string | null; jodi_units: string | null;
      carpet_sqft_min: number | null; carpet_sqft_max: number | null; price_min_inr: number | null; price_max_inr: number | null; units_available: number | null;
      asking_price_inr: number | null; sellable_price_inr: number | null;
      notes: string | null; confidence: string; source_ref: string | null; retrieved_at: string;
    }>(
      `SELECT id, label, config_type, unit_type, converted_from, jodi_units, carpet_sqft_min, carpet_sqft_max, price_min_inr, price_max_inr, units_available, notes,
              COALESCE(asking_price_inr, price_min_inr, price_max_inr) asking_price_inr, sellable_price_inr,
              confidence, source_ref, retrieved_at FROM project_configurations WHERE project_id = ? ORDER BY config_type = 'jodi', bedrooms, label`, [id],
    ),
    query<{ field_name: string; confidence: string; source_ref: string | null; retrieved_at: string; email: string | null }>(
      `SELECT f.field_name, f.confidence, f.source_ref, f.retrieved_at, COALESCE(u.email, u.phone) email FROM field_provenance f LEFT JOIN users u ON u.id = f.verified_by
        WHERE f.entity_type = 'project' AND f.entity_id = ? AND f.is_current = 1 ORDER BY f.field_name`, [String(id)],
    ),
    query<{ id: number; score: string; status: string; source_ref: string | null }>(
      "SELECT id, score, status, source_ref FROM location_candidates WHERE project_id = ? ORDER BY score DESC", [String(id)],
    ),
  ]);
  return {
    ...p, id: Number(p.id), lat: p.lat == null ? null : Number(p.lat), lng: p.lng == null ? null : Number(p.lng),
    registrations: regs,
    media: media.map((m) => ({ ...m, id: Number(m.id), url: m.storage_key ? publicUrl(m.storage_key) : m.external_url })),
    configurations: configs,
    provenance,
    candidates,
  };
}

const EDITABLE = ["name", "address", "description"] as const;
export type EditableField = (typeof EDITABLE)[number];

/** Editor change to a descriptive field. Requires a source note; written to field_provenance. */
export async function updateProjectField(projectId: number, field: EditableField, value: string, sourceNote: string, confidence: "verified" | "indicative", userId: number) {
  if (!EDITABLE.includes(field)) throw new Error("Field not editable");
  const v = value.trim();
  if (field === "name" && (v.length < 2 || v.length > 300)) throw new Error("Name must be 2–300 characters.");
  if (field === "address" && v.length > 600) throw new Error("Address is too long.");
  if (field === "description" && v.length > 5000) throw new Error("Description is too long.");
  if (sourceNote.trim().length < 5) throw new Error("Add a source / evidence note (URL, document, site visit…).");
  await inTx(async (conn) => {
    const src = await adminSourceId(conn);
    const [[before]] = await conn.query<RowDataPacket[]>(`SELECT ${field} AS v FROM projects WHERE id = ?`, [projectId]);
    await conn.query(`UPDATE projects SET ${field} = ? WHERE id = ?`, [v || null, projectId]);
    await conn.query("UPDATE field_provenance SET is_current = 0 WHERE entity_type='project' AND entity_id = ? AND field_name = ? AND is_current = 1", [String(projectId), field]);
    // Admin edit (owner request 2026-11-18): marked 'admin_edit' so no automated merge overwrites it; history keeps the old value.
    await conn.query(
      `INSERT INTO field_provenance (entity_type, entity_id, field_name, value_json, source_id, source_name, source_type, source_ref, retrieved_at, verified_at, verified_by,
                                     confidence, confidence_score, extraction_method)
       VALUES ('project', ?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(), ?, ?, ?, ?, 'manual')`,
      [String(projectId), field, JSON.stringify(v), src, ADMIN_EDIT_SOURCE_NAME, ADMIN_EDIT_SOURCE_TYPE, (scrub(sourceNote.trim()) ?? "").slice(0, 1000),
        confidence === "verified" ? new Date() : null, userId, confidence, confidence === "verified" ? 1 : 0.8],
    );
    if ((before?.v ?? null) !== (v || null)) {
      await conn.query("INSERT INTO record_history (entity, entity_id, field, old_value, new_value, source, changed_by) VALUES ('project', ?, ?, ?, ?, ?, ?)", [
        String(projectId), field, before?.v == null ? null : String(before.v).slice(0, 2000), v ? v.slice(0, 2000) : null, ADMIN_EDIT_SOURCE_NAME, userId,
      ]);
    }
    await audit(conn, userId, `project.update_${field}`, "project", String(projectId), { before: before?.v ?? null, after: v, sourceNote });
  });
}

export async function setPublished(projectId: number, published: boolean, userId: number) {
  await inTx(async (conn) => {
    await conn.query("UPDATE projects SET is_published = ? WHERE id = ?", [published ? 1 : 0, projectId]);
    await audit(conn, userId, published ? "project.publish" : "project.unpublish", "project", String(projectId), {});
  });
}

export type ConfigInput = {
  label: string; carpetMin: number | null; carpetMax: number | null; sourceRef: string; confidence: "verified" | "indicative";
  /** Builder asking price, whole rupees (public). Also written to price_min_inr / price_max_inr for lists and filters. */
  askingPrice: number | null;
  /** Sellable price, whole rupees (staff only; never on a public surface). Optional. */
  sellablePrice?: number | null;
  /** Structured type (owner request 2026-12-16). When given, `label` is generated from it. */
  structure?: StructuredConfig | null;
  unitsAvailable?: number | null;
  notes?: string | null;
};

/** Generated label, bedrooms sort key and the structured columns for a configuration row. */
function configColumns(c: ConfigInput) {
  if (c.structure) {
    const err = validateConfig(c.structure);
    if (err) throw new Error(err);
    const st = c.structure;
    return {
      label: configLabel(st), bedrooms: configBedrooms(st), configType: st.configType,
      unitType: st.configType === "jodi" ? null : st.unitType, convertedFrom: st.configType === "converted" ? st.convertedFrom : null,
      jodiUnits: st.configType === "jodi" ? sortUnits(st.jodiUnits).join("+") : null,
    };
  }
  const bedrooms = Number(c.label.match(/(\d+(?:\.\d)?)\s*BHK/i)?.[1] ?? NaN);
  return { label: c.label.trim(), bedrooms: Number.isFinite(bedrooms) ? bedrooms : null, configType: "standard" as const, unitType: null, convertedFrom: null, jodiUnits: null };
}

/** Configuration / price row with a mandatory source. Also refreshes the project's price range. */
export async function addConfiguration(projectId: number, c: ConfigInput, userId: number): Promise<number> {
  checkConfig(c);
  const k = configColumns(c);
  let newId = 0;
  await inTx(async (conn) => {
    const src = await adminSourceId(conn);
    const [ins] = await conn.query<ResultSetHeader>(
      `INSERT INTO project_configurations (project_id, label, config_type, unit_type, converted_from, jodi_units, bedrooms, carpet_sqft_min, carpet_sqft_max,
                                          price_min_inr, price_max_inr, asking_price_inr, sellable_price_inr, units_available, notes, confidence, source_id, source_ref, retrieved_at, updated_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(), ?)`,
      [projectId, k.label, k.configType, k.unitType, k.convertedFrom, k.jodiUnits, k.bedrooms, c.carpetMin, c.carpetMax, c.askingPrice, c.askingPrice, c.askingPrice, c.sellablePrice ?? null,
        c.unitsAvailable ?? null, c.notes?.trim() || null, c.confidence, src, c.sourceRef.trim().slice(0, 1000), userId],
    );
    newId = Number(ins.insertId);
    await refreshPrice(conn, projectId);
    await audit(conn, userId, "project.add_configuration", "project", String(projectId), { ...c, label: k.label, configId: newId });
  });
  return newId;
}

function checkConfig(c: ConfigInput) {
  if (!c.structure && !/^[\w .+/():&-]{1,60}$/.test(c.label)) throw new Error("Label like '2 BHK' (max 60 chars).");
  if (c.sourceRef.trim().length < 5) throw new Error("A source (URL, document or dated site visit) is required.");
  const priceErr = checkPrices(c.askingPrice, c.sellablePrice ?? null);
  if (priceErr) throw new Error(priceErr);
  for (const [a, b] of [[c.carpetMin, c.carpetMax]] as const) {
    if (a != null && (a <= 0 || !Number.isFinite(a))) throw new Error("Values must be positive numbers.");
    if (b != null && (b <= 0 || !Number.isFinite(b))) throw new Error("Values must be positive numbers.");
    if (a != null && b != null && b < a) throw new Error("Max must be ≥ min.");
  }
  if (c.unitsAvailable != null && (!Number.isInteger(c.unitsAvailable) || c.unitsAvailable < 0 || c.unitsAvailable > 100000)) throw new Error("Units available: a whole number.");
  if ((c.notes ?? "").length > 300) throw new Error("Notes: 300 characters max.");
}

/** Edit a configuration / price row (admin correction). The previous row is kept in audit_log and record_history. */
export async function updateConfiguration(projectId: number, configId: number, c: ConfigInput, userId: number) {
  checkConfig(c);
  const k = configColumns(c);
  await inTx(async (conn) => {
    const [[before]] = await conn.query<RowDataPacket[]>("SELECT * FROM project_configurations WHERE id = ? AND project_id = ? FOR UPDATE", [configId, projectId]);
    if (!before) throw new Error("This configuration is no longer on the project.");
    const src = await adminSourceId(conn);
    await conn.query(
      `UPDATE project_configurations SET label = ?, config_type = ?, unit_type = ?, converted_from = ?, jodi_units = ?, bedrooms = ?, carpet_sqft_min = ?, carpet_sqft_max = ?,
              price_min_inr = ?, price_max_inr = ?, asking_price_inr = ?, sellable_price_inr = ?, units_available = ?, notes = ?, confidence = ?, source_id = ?, source_ref = ?,
              retrieved_at = UTC_TIMESTAMP(), updated_by = ?
        WHERE id = ?`,
      [k.label, k.configType, k.unitType, k.convertedFrom, k.jodiUnits, k.bedrooms, c.carpetMin, c.carpetMax, c.askingPrice, c.askingPrice, c.askingPrice, c.sellablePrice ?? null,
        c.unitsAvailable ?? null, c.notes?.trim() || null, c.confidence, src, c.sourceRef.trim().slice(0, 1000), userId, configId],
    );
    await refreshPrice(conn, projectId);
    await conn.query("INSERT INTO record_history (entity, entity_id, field, old_value, new_value, source, changed_by) VALUES ('project_configurations', ?, '_row', ?, ?, ?, ?)", [
      `${projectId}:${configId}`, JSON.stringify(before).slice(0, 2000), JSON.stringify({ ...c, label: k.label }).slice(0, 2000), ADMIN_EDIT_SOURCE_NAME, userId,
    ]);
    await audit(conn, userId, "project.update_configuration", "project", String(projectId), { configId, before, after: { ...c, label: k.label } });
  });
}

export async function removeConfiguration(projectId: number, configId: number, userId: number) {
  await inTx(async (conn) => {
    const [[row]] = await conn.query<RowDataPacket[]>("SELECT * FROM project_configurations WHERE id = ? AND project_id = ? FOR UPDATE", [configId, projectId]);
    await conn.query("DELETE FROM project_configurations WHERE id = ? AND project_id = ?", [configId, projectId]);
    await refreshPrice(conn, projectId);
    if (row) {
      await conn.query("INSERT INTO record_history (entity, entity_id, field, old_value, new_value, source, changed_by) VALUES ('project_configurations', ?, '_row', ?, NULL, ?, ?)", [
        `${projectId}:${configId}`, JSON.stringify(row).slice(0, 2000), ADMIN_EDIT_SOURCE_NAME, userId,
      ]);
    }
    // The full removed row stays in the audit log.
    await audit(conn, userId, "project.remove_configuration", "project", String(projectId), { configId, deleted: row ?? null });
  });
}

async function refreshPrice(conn: PoolConnection, projectId: number) {
  // Project price = range across sourced configuration rows; confidence = the weakest one used.
  await conn.query(
    `UPDATE projects p
        SET price_min_inr = c.mn, price_max_inr = c.mx, price_confidence = COALESCE(c.conf, 'unavailable')
       FROM (SELECT CAST(? AS bigint) pid) x LEFT JOIN (
        SELECT project_id, MIN(price_min_inr) mn, MAX(COALESCE(price_max_inr, price_min_inr)) mx,
               IF(SUM(confidence <> 'verified') > 0, 'indicative', 'verified') conf
          FROM project_configurations WHERE project_id = ? AND price_min_inr IS NOT NULL GROUP BY project_id
      ) c ON c.project_id = x.pid
      WHERE p.id = x.pid`,
    [projectId, projectId],
  );
}

export type MediaMeta = { rights: Rights; rightsHolder: string; attribution: string; evidenceUrl: string; role: string };

function checkRights(m: MediaMeta) {
  if (PUBLIC_RIGHTS.has(m.rights) && m.rights !== "owned" && m.rights !== "public_domain" && m.evidenceUrl.trim().length < 5) {
    throw new Error("Public media needs permission/licence evidence (URL or document reference).");
  }
}

export async function addMediaFile(projectId: number, buf: Buffer, meta: MediaMeta, userId: number) {
  if (buf.length > 10 * 1024 * 1024) throw new Error("Files must be 10 MB or smaller.");
  const type = sniffType(buf);
  if (!type) throw new Error("Only JPEG, PNG, WebP images and PDF brochures are accepted.");
  checkRights(meta);
  const sha = createHash("sha256").update(buf).digest("hex");
  const [existing] = await query<{ id: number }>("SELECT id FROM media_assets WHERE sha256 = ?", [sha]);
  let mediaId = existing ? Number(existing.id) : 0;
  if (!mediaId) {
    const key = `projects/${projectId}/${sha.slice(0, 16)}.${type.ext}`;
    await putFile(key, buf, type.mime);
    const size = type.kind === "image" ? imageSize(buf) : null;
    const [res] = await pool().query<import("@/lib/pg-compat").ResultSetHeader>(
      `INSERT INTO media_assets (kind, storage_key, mime, width, height, bytes, sha256, rights, rights_holder, licence, permission_evidence_url, attribution, uploaded_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`,
      [type.kind === "pdf" ? "brochure_pdf" : meta.role === "floor_plan" ? "floor_plan" : "image", key, type.mime, size?.width ?? null, size?.height ?? null,
        buf.length, sha, meta.rights, meta.rightsHolder || null, meta.evidenceUrl || null, meta.attribution || null, userId],
    );
    mediaId = res.insertId;
  }
  await inTx(async (conn) => {
    await conn.query("INSERT IGNORE INTO project_media (project_id, media_id, role, sort) VALUES (?, ?, ?, 0)", [projectId, mediaId, meta.role || "gallery"]);
    await audit(conn, userId, "media.add", "project", String(projectId), { mediaId, rights: meta.rights });
  });
  return mediaId;
}

export async function addVideoEmbed(projectId: number, url: string, meta: MediaMeta, userId: number) {
  const id = youtubeId(url);
  if (!id) throw new Error("Only YouTube video links are supported (use the developer's official channel).");
  if (meta.rightsHolder.trim().length < 2) throw new Error("Name the channel / rights holder.");
  const embed = `https://www.youtube-nocookie.com/embed/${id}`;
  await inTx(async (conn) => {
    const [res] = await conn.query<import("@/lib/pg-compat").ResultSetHeader>(
      `INSERT INTO media_assets (kind, external_url, rights, rights_holder, permission_evidence_url, attribution, uploaded_by)
       VALUES ('video_embed', ?, 'platform_embed', ?, ?, ?, ?)`,
      [embed, meta.rightsHolder.trim(), url.trim(), meta.attribution || meta.rightsHolder.trim(), userId],
    );
    await conn.query("INSERT INTO project_media (project_id, media_id, role, sort) VALUES (?, ?, 'video', 0)", [projectId, res.insertId]);
    await audit(conn, userId, "media.add_video", "project", String(projectId), { url });
  });
}

export async function updateMediaRights(mediaId: number, meta: Omit<MediaMeta, "role">, userId: number) {
  checkRights({ ...meta, role: "" });
  await inTx(async (conn) => {
    // Internal documents (price sheets, legal papers…) are never public, whatever rights are chosen.
    const [[internal]] = await conn.query<RowDataPacket[]>(
      `SELECT COUNT(*) n FROM project_media WHERE media_id = ? AND role IN (${[...INTERNAL_DOC_ROLES].map(() => "?").join(",")})`, [mediaId, ...INTERNAL_DOC_ROLES],
    );
    if (Number(internal.n) > 0 && PUBLIC_RIGHTS.has(meta.rights)) throw new Error("Price sheets, payment plans, approvals and legal documents are staff-only and cannot be shown publicly.");
    // A staff choice of display rights is the review: the photo may then be a card image too (display_approved).
    const pub = PUBLIC_RIGHTS.has(meta.rights);
    await conn.query(
      `UPDATE media_assets SET rights = ?, rights_holder = ?, permission_evidence_url = ?, attribution = ?, display_approved = ?, review_status = ?,
              reviewed_by = ?, reviewed_at = UTC_TIMESTAMP() WHERE id = ?`,
      [meta.rights, meta.rightsHolder || null, meta.evidenceUrl || null, meta.attribution || null, pub ? 1 : 0, pub ? "approved" : "pending", userId, mediaId],
    );
    await audit(conn, userId, "media.update_rights", "media", String(mediaId), meta);
  });
}

export async function removeMedia(projectId: number, mediaId: number, userId: number) {
  let keyToDelete: string | null = null;
  await inTx(async (conn) => {
    await conn.query("DELETE FROM project_media WHERE project_id = ? AND media_id = ?", [projectId, mediaId]);
    const [[left]] = await conn.query<RowDataPacket[]>("SELECT COUNT(*) n FROM project_media WHERE media_id = ?", [mediaId]);
    if (Number(left.n) === 0) {
      const [[m]] = await conn.query<RowDataPacket[]>("SELECT storage_key FROM media_assets WHERE id = ?", [mediaId]);
      keyToDelete = m?.storage_key ?? null;
      await conn.query("DELETE FROM media_assets WHERE id = ?", [mediaId]);
    }
    await audit(conn, userId, "media.remove", "project", String(projectId), { mediaId });
  });
  if (keyToDelete) await deleteFile(keyToDelete);
}

/** Group phases: move a RERA registration into this project. A project left empty is unpublished (not deleted). */
export async function attachRegistration(projectId: number, reraIdRaw: string, userId: number) {
  const reraId = reraIdRaw.trim().toUpperCase();
  await inTx(async (conn) => {
    const [[r]] = await conn.query<RowDataPacket[]>("SELECT rera_id, project_id FROM rera_registrations WHERE rera_id = ? FOR UPDATE", [reraId]);
    if (!r) throw new Error(`RERA ID ${reraId} not found.`);
    if (Number(r.project_id) === projectId) throw new Error("Already part of this project.");
    const from = r.project_id == null ? null : Number(r.project_id);
    await conn.query("UPDATE rera_registrations SET project_id = ?, grouping_method = 'manual', grouping_confidence = 1.00 WHERE rera_id = ?", [projectId, reraId]);
    if (from) {
      const [[left]] = await conn.query<RowDataPacket[]>("SELECT COUNT(*) n FROM rera_registrations WHERE project_id = ?", [from]);
      if (Number(left.n) === 0) await conn.query("UPDATE projects SET is_published = 0 WHERE id = ?", [from]);
    }
    await recomputeProjects(conn, [projectId, ...(from ? [from] : [])]);
    await audit(conn, userId, "project.attach_registration", "project", String(projectId), { reraId, fromProject: from });
  });
}

/** Undo grouping: move a registration back to its own (original seed) project, or a new one. */
export async function detachRegistration(projectId: number, reraIdRaw: string, userId: number) {
  const reraId = reraIdRaw.trim().toUpperCase();
  await inTx(async (conn) => {
    const [[cnt]] = await conn.query<RowDataPacket[]>("SELECT COUNT(*) n FROM rera_registrations WHERE project_id = ?", [projectId]);
    if (Number(cnt.n) <= 1) throw new Error("A project needs at least one registration.");
    const [[seed]] = await conn.query<RowDataPacket[]>("SELECT id FROM projects WHERE seed_rera_id = ?", [reraId]);
    if (!seed) throw new Error("No original project record for this registration.");
    if (Number(seed.id) === projectId) throw new Error("This is the project's own original registration; detach the others instead.");
    await conn.query("UPDATE rera_registrations SET project_id = ?, grouping_method = 'single' WHERE rera_id = ? AND project_id = ?", [seed.id, reraId, projectId]);
    await conn.query("UPDATE projects SET is_published = 1 WHERE id = ?", [seed.id]);
    await recomputeProjects(conn, [projectId, Number(seed.id)]);
    await audit(conn, userId, "project.detach_registration", "project", String(projectId), { reraId, toProject: Number(seed.id) });
  });
}
