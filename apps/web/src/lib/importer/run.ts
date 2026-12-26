import "server-only";
import { createHash } from "node:crypto";
import type { PoolConnection, RowDataPacket } from "@/lib/pg-compat";
import { pool } from "../db";
import { ADMIN_EDIT_SOURCE_TYPE } from "../dd/merge-pure";
import {
  diffRow, parseMahareraCsv, projectSlug, slugify, TRACKED_FIELDS,
  type NormalizedRow, type TrackedField,
} from "./maharera";

export const SOURCE_CODE = "askrera_maharera_projects";
const BATCH = 500;

export type DryRunStats = {
  fileName: string;
  sha256: string;
  asOf: string | null;
  totalRows: number;
  inScope: number;
  outOfScope: number;
  invalidRows: number;
  duplicateIds: number;
  newRegistrations: number;
  changedRegistrations: number;
  unchangedRegistrations: number;
  missingFromSnapshot: number;
  changesByField: Partial<Record<TrackedField, number>>;
  qaFlags: Record<string, number>;
  byDistrict: Record<string, number>;
  byStatus: Record<string, number>;
  unmappedTalukas: Record<string, number>;
  errorsSample: { rowNum: number; reraId: string; error: string }[];
  previouslyPublishedSameFile: boolean;
};

export type PublishStats = {
  registrationsInserted: number;
  registrationsUpdated: number;
  historyRows: number;
  projectsCreated: number;
  developersCreated: number;
  pincodes: number;
  flaggedMissingFromSnapshot: number;
};

type ExistingReg = Record<TrackedField, string | number | null> & { reraId: string };

function chunk<T>(arr: T[], size = BATCH): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

function inc(map: Record<string, number>, key: string) {
  map[key] = (map[key] ?? 0) + 1;
}

async function sourceId(conn: PoolConnection, code = SOURCE_CODE): Promise<number> {
  const [rows] = await conn.query<RowDataPacket[]>("SELECT id FROM sources WHERE code = ?", [code]);
  if (!rows[0]) throw new Error(`Source '${code}' is missing — run migrations.`);
  return Number(rows[0].id);
}

async function loadExisting(conn: PoolConnection): Promise<Map<string, ExistingReg>> {
  const [rows] = await conn.query<RowDataPacket[]>(
    `SELECT rera_id, registered_name, promoter_name_raw, project_type_raw, status, raw_district, raw_taluka, pincode,
            DATE_FORMAT(registration_date,'%Y-%m-%d') rd, DATE_FORMAT(original_completion,'%Y-%m-%d') oc,
            DATE_FORMAT(proposed_completion,'%Y-%m-%d') pc, total_units
       FROM rera_registrations`,
  );
  const map = new Map<string, ExistingReg>();
  for (const r of rows) {
    map.set(r.rera_id, {
      reraId: r.rera_id,
      registeredName: r.registered_name,
      promoterName: r.promoter_name_raw,
      projectTypeRaw: r.project_type_raw,
      status: r.status,
      rawDistrict: r.raw_district,
      rawTaluka: r.raw_taluka,
      pincode: r.pincode,
      registrationDate: r.rd,
      originalCompletion: r.oc,
      proposedCompletion: r.pc,
      totalUnits: r.total_units == null ? null : Number(r.total_units),
    });
  }
  return map;
}

async function loadGeoMappings(conn: PoolConnection): Promise<Map<string, number>> {
  const [rows] = await conn.query<RowDataPacket[]>("SELECT raw_district, raw_taluka, area_id FROM geo_raw_mappings");
  return new Map(rows.map((r) => [`${r.raw_district}|${r.raw_taluka}`, Number(r.area_id)]));
}

/** Parse, validate and diff a file; stores it as a staged import. Writes nothing to live tables. */
/**
 * Stage a MahaRERA registrations CSV (AskRera column layout; extra columns are ignored). `sourceCode` names the
 * `sources` row the registrations are attributed to (default: the AskRera CSV).
 */
export async function stageImport(
  buffer: Buffer,
  fileName: string,
  userId: number | null,
  sourceCode: string = SOURCE_CODE,
): Promise<{ importId: number; stats: DryRunStats }> {
  const sha256 = createHash("sha256").update(buffer).digest("hex");
  const parsed = parseMahareraCsv(buffer.toString("utf8"));
  const conn = await pool().getConnection();
  try {
    const srcId = await sourceId(conn, sourceCode);
    const existing = await loadExisting(conn);
    const geo = await loadGeoMappings(conn);

    const stats: DryRunStats = {
      fileName, sha256, asOf: parsed.asOf, totalRows: parsed.totalRows, inScope: parsed.inScope.length,
      outOfScope: parsed.outOfScope, invalidRows: parsed.errors.length, duplicateIds: parsed.duplicateIds.length,
      newRegistrations: 0, changedRegistrations: 0, unchangedRegistrations: 0, missingFromSnapshot: 0,
      changesByField: {}, qaFlags: {}, byDistrict: {}, byStatus: {}, unmappedTalukas: {},
      errorsSample: parsed.errors.slice(0, 20), previouslyPublishedSameFile: false,
    };
    const inFile = new Set<string>();
    for (const row of parsed.inScope) {
      inFile.add(row.reraId);
      inc(stats.byDistrict, row.rawDistrict === "Raigarh" ? "Raigad" : row.rawDistrict);
      inc(stats.byStatus, row.status);
      row.qaFlags.forEach((f) => inc(stats.qaFlags, f));
      if (!geo.has(`${row.rawDistrict}|${row.rawTaluka}`)) inc(stats.unmappedTalukas, `${row.rawDistrict} / ${row.rawTaluka}`);
      const prev = existing.get(row.reraId);
      if (!prev) stats.newRegistrations++;
      else {
        const changes = diffRow(prev, row);
        if (changes.length) {
          stats.changedRegistrations++;
          changes.forEach((c) => (stats.changesByField[c.field] = (stats.changesByField[c.field] ?? 0) + 1));
        } else stats.unchangedRegistrations++;
      }
    }
    for (const id of existing.keys()) if (!inFile.has(id)) stats.missingFromSnapshot++;

    const [same] = await conn.query<RowDataPacket[]>(
      "SELECT id FROM imports WHERE file_sha256 = ? AND status = 'published' LIMIT 1", [sha256],
    );
    stats.previouslyPublishedSameFile = same.length > 0;

    await conn.beginTransaction();
    const [res] = await conn.query<import("@/lib/pg-compat").ResultSetHeader>(
      "INSERT INTO imports (source_id, file_name, file_sha256, kind, status, stats_json, created_by) VALUES (?, ?, ?, 'maharera_csv', 'dry_run', ?, ?)",
      [srcId, fileName.slice(0, 300), sha256, JSON.stringify(stats), userId],
    );
    const importId = res.insertId;
    for (const part of chunk(parsed.inScope)) {
      await conn.query("INSERT INTO raw_import_rows (import_id, row_num, data_json) VALUES ?", [
        part.map((r) => [importId, r.rowNum, JSON.stringify(r)]),
      ]);
    }
    await conn.query(
      "INSERT INTO audit_log (actor_id, action, entity_type, entity_id, diff_json) VALUES (?, 'import.staged', 'import', ?, ?)",
      [userId, String(importId), JSON.stringify({ fileName, sha256, inScope: stats.inScope })],
    );
    await conn.commit();
    return { importId, stats };
  } catch (e) {
    await conn.rollback().catch(() => {});
    throw e;
  } finally {
    conn.release();
  }
}

/** Apply a staged import to the live tables in one transaction. Never deletes registrations. */
export async function publishImport(importId: number, userId: number | null): Promise<PublishStats> {
  const conn = await pool().getConnection();
  try {
    const [imp] = await conn.query<RowDataPacket[]>("SELECT id, status, source_id FROM imports WHERE id = ?", [importId]);
    if (!imp[0]) throw new Error(`Import ${importId} not found`);
    if (imp[0].status !== "dry_run") throw new Error(`Import ${importId} is '${imp[0].status}', expected 'dry_run'`);
    const srcId = Number(imp[0].source_id);

    const [rawRows] = await conn.query<RowDataPacket[]>(
      "SELECT data_json FROM raw_import_rows WHERE import_id = ? ORDER BY row_num", [importId],
    );
    const rows: NormalizedRow[] = rawRows.map((r) => JSON.parse(r.data_json));
    if (!rows.length) throw new Error("Import has no in-scope rows");

    await conn.beginTransaction();
    const existing = await loadExisting(conn);
    const geo = await loadGeoMappings(conn);
    const stats: PublishStats = {
      registrationsInserted: 0, registrationsUpdated: 0, historyRows: 0, projectsCreated: 0,
      developersCreated: 0, pincodes: 0, flaggedMissingFromSnapshot: 0,
    };

    // 1) Developers (legal promoter entities), keyed by normalized name.
    const [devRows] = await conn.query<RowDataPacket[]>("SELECT id, normalized_name, slug FROM developers");
    const devByKey = new Map<string, number>(devRows.map((d) => [d.normalized_name, Number(d.id)]));
    const usedSlugs = new Set<string>(devRows.map((d) => d.slug));
    const newDevs = new Map<string, string>();
    for (const r of rows) if (r.promoterKey && !devByKey.has(r.promoterKey) && !newDevs.has(r.promoterKey)) newDevs.set(r.promoterKey, r.promoterName!);
    const devValues: unknown[][] = [];
    for (const [key, name] of newDevs) {
      let slug = slugify(name, 120) || "developer";
      for (let n = 2; usedSlugs.has(slug); n++) slug = `${slugify(name, 115) || "developer"}-${n}`;
      usedSlugs.add(slug);
      devValues.push([name.slice(0, 300), key.slice(0, 300), slug, "verified", srcId]);
    }
    for (const part of chunk(devValues)) {
      await conn.query("INSERT INTO developers (legal_name, normalized_name, slug, confidence, primary_source_id) VALUES ?", [part]);
    }
    stats.developersCreated = devValues.length;
    if (devValues.length) {
      const [all] = await conn.query<RowDataPacket[]>("SELECT id, normalized_name FROM developers");
      all.forEach((d) => devByKey.set(d.normalized_name, Number(d.id)));
    }

    // 2) Registrations: insert new, update changed, record history.
    const history: unknown[][] = [];
    const upserts: unknown[][] = [];
    for (const r of rows) {
      const prev = existing.get(r.reraId);
      if (prev) {
        const changes = diffRow(prev, r);
        if (!changes.length) continue;
        changes.forEach((c) => history.push([c.reraId, c.field, c.oldValue?.slice(0, 400) ?? null, c.newValue?.slice(0, 400) ?? null, r.asOf, importId]));
        stats.registrationsUpdated++;
      } else stats.registrationsInserted++;
      const districtId = geo.get(`${r.rawDistrict}|`) ?? null;
      const talukaId = geo.get(`${r.rawDistrict}|${r.rawTaluka}`) ?? null;
      upserts.push([
        r.reraId, r.registeredName.slice(0, 400), r.promoterKey ? devByKey.get(r.promoterKey) ?? null : null,
        r.promoterName?.slice(0, 400) ?? null, r.projectTypeRaw.slice(0, 80), r.projectType, r.status,
        r.rawDistrict, r.rawTaluka, r.pincode, districtId, talukaId, r.registrationDate, r.originalCompletion,
        r.proposedCompletion, r.totalUnits, srcId, r.asOf, r.qaFlags.join(",").slice(0, 500) || null,
      ]);
    }
    for (const part of chunk(upserts)) {
      await conn.query(
        `INSERT INTO rera_registrations (rera_id, registered_name, developer_id, promoter_name_raw, project_type_raw, project_type,
            status, raw_district, raw_taluka, pincode, district_id, taluka_id, registration_date, original_completion,
            proposed_completion, total_units, source_id, snapshot_as_of, qa_flags)
         VALUES ?
         ON DUPLICATE KEY UPDATE registered_name=VALUES(registered_name), developer_id=VALUES(developer_id),
            promoter_name_raw=VALUES(promoter_name_raw), project_type_raw=VALUES(project_type_raw), project_type=VALUES(project_type),
            status=VALUES(status), raw_district=VALUES(raw_district), raw_taluka=VALUES(raw_taluka), pincode=VALUES(pincode),
            district_id=VALUES(district_id), taluka_id=VALUES(taluka_id), registration_date=VALUES(registration_date),
            original_completion=VALUES(original_completion), proposed_completion=VALUES(proposed_completion),
            total_units=VALUES(total_units), source_id=VALUES(source_id), snapshot_as_of=VALUES(snapshot_as_of), qa_flags=VALUES(qa_flags)`,
        [part],
      );
    }
    // Admin edits win over the registry snapshot (owner request 2026-11-18): restore them; the disagreement is logged.
    await reapplyAdminRegistrationEdits(conn);

    // Unchanged rows still get the new snapshot date (they were confirmed by this snapshot).
    const asOf = rows[0].asOf;
    for (const part of chunk(rows.map((r) => r.reraId), 1000)) {
      await conn.query("UPDATE rera_registrations SET snapshot_as_of = ? WHERE rera_id IN (?)", [asOf, part]);
    }
    for (const part of chunk(history)) {
      await conn.query(
        "INSERT INTO registration_status_history (rera_id, field, old_value, new_value, snapshot_as_of, import_id) VALUES ?", [part],
      );
    }
    stats.historyRows = history.length;

    // Registrations absent from this snapshot are flagged, never deleted.
    const inFile = new Set(rows.map((r) => r.reraId));
    const missing = [...existing.keys()].filter((id) => !inFile.has(id));
    for (const part of chunk(missing, 1000)) {
      await conn.query(
        `UPDATE rera_registrations SET qa_flags = CONCAT_WS(',', NULLIF(qa_flags,''), 'missing_from_snapshot')
          WHERE rera_id IN (?) AND (qa_flags IS NULL OR FIND_IN_SET('missing_from_snapshot', qa_flags) = 0)`,
        [part],
      );
    }
    stats.flaggedMissingFromSnapshot = missing.length;

    // 3) Projects: one per registration until an editor groups phases (grouping_method = 'single').
    const [orphans] = await conn.query<RowDataPacket[]>(
      "SELECT rera_id, registered_name FROM rera_registrations WHERE project_id IS NULL",
    );
    for (const part of chunk(orphans)) {
      await conn.query(
        "INSERT INTO projects (slug, seed_rera_id, name, is_published, confidence, primary_source_id, location_status) VALUES ?",
        [part.map((o) => [projectSlug(o.registered_name, o.rera_id), o.rera_id, String(o.registered_name).slice(0, 300), 1, "verified", srcId, "pending"])],
      );
    }
    if (orphans.length) {
      await conn.query(
        `UPDATE rera_registrations r
            SET project_id = p.id, grouping_method = 'single', grouping_confidence = 1.00
           FROM projects p
          WHERE p.seed_rera_id = r.rera_id AND r.project_id IS NULL`,
      );
    }
    stats.projectsCreated = orphans.length;

    // 4) Recompute registry-derived project fields from their registrations.
    await recomputeProjects(conn);

    // 5) Pincodes seen in the snapshot, with district and (rule-based) Navi Mumbai zone.
    await conn.query(
      `INSERT INTO pincodes (pincode, district_id, market_zone_id, source_id)
       SELECT r.pincode, MIN(r.district_id), MAX(z.id), ?
         FROM rera_registrations r
         LEFT JOIN navi_mumbai_pincode_rules nm ON nm.pincode = r.pincode
         LEFT JOIN geo_areas z ON z.level = 'market_zone' AND z.slug = 'navi-mumbai' AND nm.pincode IS NOT NULL
        WHERE r.pincode IS NOT NULL
        GROUP BY r.pincode
       ON DUPLICATE KEY UPDATE district_id = VALUES(district_id), market_zone_id = VALUES(market_zone_id)`,
      [srcId],
    );
    const [[pc]] = await conn.query<RowDataPacket[]>("SELECT COUNT(*) n FROM pincodes");
    stats.pincodes = Number(pc.n);

    const [[cur]] = await conn.query<RowDataPacket[]>("SELECT stats_json FROM imports WHERE id = ?", [importId]);
    const merged = { ...(cur?.stats_json ? JSON.parse(cur.stats_json) : {}), publish: stats };
    await conn.query("UPDATE imports SET status = 'published', stats_json = ? WHERE id = ?", [JSON.stringify(merged), importId]);
    await conn.query(
      "INSERT INTO audit_log (actor_id, action, entity_type, entity_id, diff_json) VALUES (?, 'import.published', 'import', ?, ?)",
      [userId, String(importId), JSON.stringify(stats)],
    );
    await conn.commit();
    return stats;
  } catch (e) {
    await conn.rollback().catch(() => {});
    await pool().query("UPDATE imports SET status = 'failed' WHERE id = ? AND status = 'dry_run'", [importId]).catch(() => {});
    throw e;
  } finally {
    conn.release();
  }
}

/** Registration columns an editor can change in Admin → Projects → [id] (see lib/project-edit/specs.ts). */
const ADMIN_REGISTRATION_COLS = new Set([
  "registered_name", "promoter_name_raw", "project_type", "project_type_raw", "status", "registration_date", "original_completion",
  "proposed_completion", "total_units", "pincode",
]);

/**
 * Re-applies current admin edits of rera_registrations after a snapshot upsert. A differing snapshot value is recorded in
 * conflict_log (resolution 'manual', resolved: the admin value stands) so the team can review it.
 */
export async function reapplyAdminRegistrationEdits(conn: PoolConnection): Promise<number> {
  const [held] = await conn.query<RowDataPacket[]>(
    `SELECT entity_id, field_name, value_json, source_name FROM field_provenance
      WHERE entity_type = 'rera_registrations' AND source_type = ? AND is_current = 1`,
    [ADMIN_EDIT_SOURCE_TYPE],
  );
  let restored = 0;
  for (const h of held) {
    const col = String(h.field_name);
    if (!ADMIN_REGISTRATION_COLS.has(col)) continue;
    const want = h.value_json == null ? null : JSON.parse(h.value_json);
    const [[cur]] = await conn.query<RowDataPacket[]>(`SELECT \`${col}\` v FROM rera_registrations WHERE rera_id = ? FOR UPDATE`, [h.entity_id]);
    if (!cur) continue;
    const norm = (v: unknown) => (v == null ? null : /date|completion/.test(col) ? String(v).slice(0, 10) : String(v).trim());
    if (norm(cur.v) === norm(want)) continue;
    await conn.query(`UPDATE rera_registrations SET \`${col}\` = ? WHERE rera_id = ?`, [want, h.entity_id]);
    await conn.query(
      `INSERT INTO conflict_log (entity, entity_id, field, value_a, source_a, value_b, source_b, resolution, resolution_note, resolved_at)
       VALUES ('rera_registrations', ?, ?, ?, ?, ?, 'registry snapshot import', 'manual', 'Admin edit kept; snapshot value not applied.', UTC_TIMESTAMP())`,
      [h.entity_id, col, norm(want), String(h.source_name ?? "Admin edit").slice(0, 200), norm(cur.v)],
    );
    restored++;
  }
  return restored;
}

/** Recompute registry-derived project fields (status roll-up, completion range, units, geo, search text). */
export async function recomputeProjects(conn: PoolConnection, projectIds?: number[]): Promise<void> {
  if (projectIds && projectIds.length === 0) return;
  const scope = projectIds ? `AND r.project_id IN (${projectIds.map(() => "?").join(",")})` : "";
  await conn.query(
    `UPDATE projects p
         SET derived_status = (ARRAY['unknown','deregistered','lapsed','completed','abeyance','ongoing_extended','ongoing'])[a.srank + 1],
             earliest_completion = a.ec, latest_completion = a.lc, total_units = a.units,
             developer_id = a.dev, district_id = a.district, taluka_id = a.taluka, pincode = a.pin,
             project_type = a.ptype,
             search_text = CONCAT_WS(' ', d.legal_name, t.name, di.name, a.pin, a.ids)
        FROM (
          SELECT r.project_id,
                 MAX(CASE r.status WHEN 'ongoing' THEN 6 WHEN 'ongoing_extended' THEN 5 WHEN 'abeyance' THEN 4
                       WHEN 'completed' THEN 3 WHEN 'lapsed' THEN 2 WHEN 'deregistered' THEN 1 ELSE 0 END) AS srank,
                 MIN(r.proposed_completion) AS ec, MAX(r.proposed_completion) AS lc,
                 IF(COUNT(*) = COUNT(r.total_units), SUM(r.total_units), NULL) AS units,
                 MIN(r.developer_id) AS dev, MIN(r.district_id) AS district, MIN(r.taluka_id) AS taluka,
                 MIN(r.pincode) AS pin, MIN(r.project_type) AS ptype,
                 GROUP_CONCAT(r.rera_id SEPARATOR ' ') AS ids
            FROM rera_registrations r WHERE r.project_id IS NOT NULL ${scope} GROUP BY r.project_id
        ) a
        LEFT JOIN developers d ON d.id = a.dev
        LEFT JOIN geo_areas t ON t.id = a.taluka
        LEFT JOIN geo_areas di ON di.id = a.district
       WHERE a.project_id = p.id`,
    projectIds ?? [],
  );
}

export { TRACKED_FIELDS };
