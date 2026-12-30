import "server-only";
import type { PoolConnection, RowDataPacket } from "@/lib/pg-compat";
import { pool } from "./db";
import { metresOffshore } from "./geo/coast";
import { needsPinSql } from "./area-pin";

/**
 * Location changes for projects. Rules (docs/DATA_SOURCES_POLICY.md):
 *  - OSM/geocoder candidates become 'geocoded' (indicative) only when an editor approves them.
 *  - A 'verified' location (editor-placed with evidence) is never replaced by a lower-confidence candidate.
 *  - Every change writes field_provenance + audit_log.
 */

const MMR = { lat: [18.0, 20.5], lng: [72.0, 74.0] };

export function assertInMmr(lat: number, lng: number) {
  if (!(lat >= MMR.lat[0] && lat <= MMR.lat[1] && lng >= MMR.lng[0] && lng <= MMR.lng[1])) {
    throw new Error("Location is outside the MMR area.");
  }
  if (metresOffshore(lat, lng) > 200) throw new Error("This point is in the sea. Check the latitude and longitude.");
  // 19.000000, 72.900000: a whole or tenth of a degree is a placeholder, not a position (a tenth is about 11 km).
  const rounded = (v: number) => Math.abs(v * 10 - Math.round(v * 10)) < 1e-6;
  if (rounded(lat) && rounded(lng)) throw new Error("This point is rounded to a tenth of a degree or more, so it is not a real position.");
}

async function writeLocation(
  conn: PoolConnection,
  o: { projectId: number; lat: number; lng: number; status: "verified" | "geocoded"; sourceId: number; sourceRef: string | null; accuracyM: number; userId: number; confidence: "verified" | "indicative" },
) {
  await conn.query(
    `UPDATE projects SET lat = ?, lng = ?, location_status = ?, location_source_id = ?, location_accuracy_m = ?,
            last_verified_at = IF(? = 'verified', UTC_TIMESTAMP(), last_verified_at), verified_by = IF(? = 'verified', ?, verified_by)
      WHERE id = ?`,
    [o.lat, o.lng, o.status, o.sourceId, o.accuracyM, o.status, o.status, o.userId, o.projectId],
  );
  await conn.query(
    `INSERT INTO project_locations (project_id, lng, lat) VALUES (?, ?, ?)
     ON DUPLICATE KEY UPDATE lng = VALUES(lng), lat = VALUES(lat)`,
    [o.projectId, o.lng, o.lat],
  );
  await conn.query(
    "UPDATE field_provenance SET is_current = 0 WHERE entity_type = 'project' AND entity_id = ? AND field_name = 'location' AND is_current = 1",
    [String(o.projectId)],
  );
  await conn.query(
    `INSERT INTO field_provenance (entity_type, entity_id, field_name, value_json, source_id, source_ref, retrieved_at, verified_at, verified_by, confidence)
     VALUES ('project', ?, 'location', ?, ?, ?, UTC_TIMESTAMP(), ?, ?, ?)`,
    [String(o.projectId), JSON.stringify({ lat: o.lat, lng: o.lng }), o.sourceId, o.sourceRef, o.confidence === "verified" ? new Date() : null, o.userId, o.confidence],
  );
}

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

export async function approveCandidate(candidateId: number, userId: number): Promise<void> {
  await inTx(async (conn) => {
    const [[c]] = await conn.query<RowDataPacket[]>(
      `SELECT c.*, p.location_status FROM location_candidates c JOIN projects p ON p.id = c.project_id WHERE c.id = ? FOR UPDATE`,
      [candidateId],
    );
    if (!c) throw new Error("Candidate not found.");
    if (c.status !== "pending") throw new Error(`Candidate is already ${c.status}.`);
    if (c.location_status === "verified") throw new Error("Project already has a verified location; a lower-confidence candidate cannot replace it.");
    const lat = Number(c.lat), lng = Number(c.lng);
    assertInMmr(lat, lng);
    await writeLocation(conn, {
      projectId: Number(c.project_id), lat, lng, status: "geocoded", sourceId: Number(c.source_id), sourceRef: c.source_ref,
      accuracyM: c.method === "osm_name_match" ? 50 : 150, userId, confidence: "indicative",
    });
    await conn.query("UPDATE location_candidates SET status = 'approved', reviewed_by = ?, reviewed_at = UTC_TIMESTAMP() WHERE id = ?", [userId, candidateId]);
    await conn.query(
      "UPDATE location_candidates SET status = 'superseded' WHERE project_id = ? AND id <> ? AND status = 'pending'",
      [c.project_id, candidateId],
    );
    await conn.query(
      "INSERT INTO audit_log (actor_id, action, entity_type, entity_id, diff_json) VALUES (?, 'location.approve_candidate', 'project', ?, ?)",
      [userId, String(c.project_id), JSON.stringify({ candidateId, lat, lng, sourceRef: c.source_ref, score: Number(c.score) })],
    );
  });
}

export async function rejectCandidate(candidateId: number, userId: number): Promise<void> {
  const [res] = await pool().query<import("@/lib/pg-compat").ResultSetHeader>(
    "UPDATE location_candidates SET status = 'rejected', reviewed_by = ?, reviewed_at = UTC_TIMESTAMP() WHERE id = ? AND status = 'pending'",
    [userId, candidateId],
  );
  if (res.affectedRows === 0) throw new Error("Candidate not found or already reviewed.");
  await pool().query(
    "INSERT INTO audit_log (actor_id, action, entity_type, entity_id) VALUES (?, 'location.reject_candidate', 'location_candidate', ?)",
    [userId, String(candidateId)],
  );
}

/** Approve all pending candidates with score ≥ min whose project has exactly one pending candidate. */
export async function bulkApprove(minScore: number, userId: number): Promise<{ approved: number; skipped: number }> {
  // `!(x >= 0.85)` also rejects NaN / non-numbers coming from a client-supplied server-action argument.
  minScore = Number(minScore);
  if (!(minScore >= 0.85 && minScore <= 1)) throw new Error("Bulk approval is limited to high-confidence candidates (score ≥ 0.85).");
  const [rows] = await pool().query<RowDataPacket[]>(
    `SELECT c.id FROM location_candidates c JOIN projects p ON p.id = c.project_id
      WHERE c.status = 'pending' AND c.score >= ? AND ${needsPinSql()}
        AND (SELECT COUNT(*) FROM location_candidates c2 WHERE c2.project_id = c.project_id AND c2.status = 'pending') = 1`,
    [minScore],
  );
  let approved = 0, skipped = 0;
  for (const r of rows) {
    try {
      await approveCandidate(Number(r.id), userId);
      approved++;
    } catch {
      skipped++;
    }
  }
  return { approved, skipped };
}

/** Editor-placed location with evidence → verified. */
export async function setManualLocation(projectId: number, lat: number, lng: number, evidence: string, userId: number, accuracyM = 25): Promise<void> {
  assertInMmr(lat, lng);
  if (evidence.trim().length < 5) throw new Error("Describe the evidence for this location (site plan, site visit, developer document…).");
  await inTx(async (conn) => {
    const [[src]] = await conn.query<RowDataPacket[]>("SELECT id FROM sources WHERE code = 'admin_entry'");
    await writeLocation(conn, {
      projectId, lat: Math.round(lat * 1e6) / 1e6, lng: Math.round(lng * 1e6) / 1e6, status: "verified",
      sourceId: Number(src.id), sourceRef: evidence.trim().slice(0, 1000), accuracyM, userId, confidence: "verified",
    });
    await conn.query("UPDATE location_candidates SET status = 'superseded' WHERE project_id = ? AND status = 'pending'", [projectId]);
    await conn.query(
      "INSERT INTO audit_log (actor_id, action, entity_type, entity_id, diff_json) VALUES (?, 'location.set_manual', 'project', ?, ?)",
      [userId, String(projectId), JSON.stringify({ lat, lng, evidence, accuracyM })],
    );
  });
}

export async function clearLocation(projectId: number, reason: string, userId: number): Promise<void> {
  await inTx(async (conn) => {
    await conn.query(
      "UPDATE projects SET lat = NULL, lng = NULL, location_status = 'pending', location_source_id = NULL, location_accuracy_m = NULL WHERE id = ?",
      [projectId],
    );
    await conn.query("DELETE FROM project_locations WHERE project_id = ?", [projectId]);
    await conn.query(
      "UPDATE field_provenance SET is_current = 0 WHERE entity_type = 'project' AND entity_id = ? AND field_name = 'location' AND is_current = 1",
      [String(projectId)],
    );
    await conn.query(
      "INSERT INTO audit_log (actor_id, action, entity_type, entity_id, diff_json) VALUES (?, 'location.clear', 'project', ?, ?)",
      [userId, String(projectId), JSON.stringify({ reason })],
    );
  });
}
