/**
 * Writes scored pin candidates into the review queue (location_candidates). Never touches projects.lat/lng
 * and never approves anything: an editor does that in Admin → Location review.
 */
import type { ResultSetHeader, RowDataPacket } from "@/lib/pg-compat";
import { pool } from "../db";
import { distanceM } from "../geo/osm-match";

/** Any scored pin (OSM/Wikidata match, Nominatim result). */
export type PinCandidate = { projectId: number; lat: number; lng: number; score: number; sourceRef: string; evidence: unknown };

export type WriteOptions = {
  method: "osm_name_match" | "geocoder" | "maharera_geotag";
  sourceId: number;
  /** Delete this source's pending candidates (same method) that the current run no longer produces. */
  pruneStale?: boolean;
  /**
   * Skip a candidate when the project already has a pending candidate from another source within this
   * distance: it would only duplicate the pin and block bulk approval (which needs exactly one pending).
   */
  skipNearOtherSourceM?: number;
  dryRun?: boolean;
};

export type WriteStats = { inserted: number; updated: number; unchanged: number; skippedCorroborating: number; pruned: number };

export async function writeCandidates(cands: PinCandidate[], o: WriteOptions): Promise<WriteStats> {
  const st: WriteStats = { inserted: 0, updated: 0, unchanged: 0, skippedCorroborating: 0, pruned: 0 };
  let others = new Map<number, Array<{ lat: number; lng: number }>>();
  if (o.skipNearOtherSourceM) {
    const [rows] = await pool().query<RowDataPacket[]>(
      "SELECT project_id, lat, lng FROM location_candidates WHERE status = 'pending' AND source_id <> ?",
      [o.sourceId],
    );
    others = new Map();
    for (const r of rows) {
      const list = others.get(Number(r.project_id)) ?? [];
      list.push({ lat: Number(r.lat), lng: Number(r.lng) });
      others.set(Number(r.project_id), list);
    }
  }
  const keep = new Set<string>();
  for (const c of cands) {
    keep.add(`${c.projectId}|${c.sourceRef}`);
    if (o.skipNearOtherSourceM && (others.get(c.projectId) ?? []).some((x) => distanceM(x.lat, x.lng, c.lat, c.lng) <= o.skipNearOtherSourceM!)) {
      st.skippedCorroborating++;
      continue;
    }
    if (o.dryRun) continue;
    // Only pending candidates are refreshed; reviewed ones (approved/rejected/superseded) stay as reviewed.
    const [res] = await pool().query<ResultSetHeader>(
      `INSERT INTO location_candidates (project_id, lat, lng, method, score, evidence_json, source_id, source_ref)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         lat = IF(status = 'pending', VALUES(lat), lat),
         lng = IF(status = 'pending', VALUES(lng), lng),
         score = IF(status = 'pending', VALUES(score), score),
         evidence_json = IF(status = 'pending', VALUES(evidence_json), evidence_json)`,
      [c.projectId, c.lat, c.lng, o.method, c.score, JSON.stringify(c.evidence), o.sourceId, c.sourceRef],
    );
    if (res.affectedRows === 1) st.inserted++;
    else if (res.affectedRows === 2) st.updated++;
    else st.unchanged++;
  }
  if (o.pruneStale && !o.dryRun) {
    const [rows] = await pool().query<RowDataPacket[]>(
      "SELECT id, project_id, source_ref FROM location_candidates WHERE status = 'pending' AND source_id = ? AND method = ?",
      [o.sourceId, o.method],
    );
    const stale = rows.filter((r) => !keep.has(`${r.project_id}|${r.source_ref}`)).map((r) => Number(r.id));
    for (let i = 0; i < stale.length; i += 500) {
      const [res] = await pool().query<ResultSetHeader>("DELETE FROM location_candidates WHERE status = 'pending' AND id IN (?)", [stale.slice(i, i + 500)]);
      st.pruned += res.affectedRows;
    }
  }
  return st;
}
