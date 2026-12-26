import "server-only";
import { Where } from "../admin-filters";
import type { PoolConnection, ResultSetHeader, RowDataPacket } from "@/lib/pg-compat";
import { pool, query } from "../db";
import { pointInPolygon, type GeoJsonPolygonish } from "../geo/osm-match";

/**
 * Review queue for facts read from official developer websites (fact_candidates).
 *
 * Approve rules (docs/ENRICHMENT.md):
 *  - address        → projects.address + field_provenance (indicative, source_ref = page URL),
 *                     refused if the current address provenance is 'verified'.
 *  - configuration  → project_configurations row (indicative, source_ref = page URL) + project price range refresh;
 *    price            refused if a verified row already covers it.
 *  - location       → a location_candidates row (method 'geocoder') for Admin → Location review.
 *                     projects.lat/lng are never written here.
 *  - rera_link      → field_provenance 'official_page' (indicative): this URL is the project's official page.
 * Every approve / reject writes audit_log.
 */

export type FactKind = "address" | "configuration" | "price" | "location" | "rera_link";
export const FACT_KINDS: FactKind[] = ["address", "configuration", "price", "location", "rera_link"];

const MMR = { lat: [18.0, 20.5], lng: [72.0, 74.0] } as const;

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

async function sourceId(conn: PoolConnection, code: string): Promise<number> {
  const [[s]] = await conn.query<RowDataPacket[]>("SELECT id FROM sources WHERE code = ?", [code]);
  if (!s) throw new Error(`Source '${code}' missing: run npm run db:migrate.`);
  return Number(s.id);
}

async function audit(conn: PoolConnection, userId: number, action: string, entityType: string, entityId: string, diff: unknown) {
  await conn.query("INSERT INTO audit_log (actor_id, action, entity_type, entity_id, diff_json) VALUES (?, ?, ?, ?, ?)", [
    userId, action, entityType, entityId, JSON.stringify(diff),
  ]);
}

/** Same SQL as refreshPrice in lib/admin-projects.ts (kept in sync by hand; that module is not exported). */
export async function refreshProjectPrice(conn: PoolConnection, projectId: number) {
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

async function currentProvenance(conn: PoolConnection, projectId: number, field: string) {
  const [[row]] = await conn.query<RowDataPacket[]>(
    "SELECT id, confidence FROM field_provenance WHERE entity_type = 'project' AND entity_id = ? AND field_name = ? AND is_current = 1 ORDER BY id DESC LIMIT 1",
    [String(projectId), field],
  );
  return row as { id: number; confidence: string } | undefined;
}

async function writeProvenance(conn: PoolConnection, o: { projectId: number; field: string; value: unknown; sourceId: number; sourceRef: string; retrievedAt: string; userId: number }) {
  await conn.query(
    "UPDATE field_provenance SET is_current = 0 WHERE entity_type = 'project' AND entity_id = ? AND field_name = ? AND is_current = 1",
    [String(o.projectId), o.field],
  );
  await conn.query(
    `INSERT INTO field_provenance (entity_type, entity_id, field_name, value_json, source_id, source_ref, retrieved_at, verified_at, verified_by, confidence)
     VALUES ('project', ?, ?, ?, ?, ?, ?, NULL, ?, 'indicative')`,
    [String(o.projectId), o.field, JSON.stringify(o.value), o.sourceId, o.sourceRef.slice(0, 1000), o.retrievedAt, o.userId],
  );
}

type Cand = {
  id: number; project_id: number; kind: FactKind; value_json: string; evidence_snippet: string; source_url: string;
  retrieved_at: string; status: string; location_status: string; address: string | null; district_id: number | null;
};

const posInt = (v: unknown) => (v == null ? null : Number.isFinite(Number(v)) && Number(v) > 0 ? Math.round(Number(v)) : null);

export async function approveFact(factId: number, userId: number): Promise<{ kind: FactKind; projectId: number; message: string }> {
  return inTx(async (conn) => {
    const [[c]] = (await conn.query<RowDataPacket[]>(
      `SELECT f.*, p.location_status, p.address, p.district_id FROM fact_candidates f JOIN projects p ON p.id = f.project_id
        WHERE f.id = ? FOR UPDATE`,
      [factId],
    )) as unknown as [Cand[]];
    if (!c) throw new Error("Fact not found.");
    if (c.status !== "pending") throw new Error(`Fact is already ${c.status}.`);
    const projectId = Number(c.project_id);
    const v = JSON.parse(c.value_json) as Record<string, unknown>;
    const src = await sourceId(conn, "developer_site");
    const url = c.source_url;
    let message: string;

    switch (c.kind) {
      case "address": {
        const address = String(v.address ?? "").trim();
        if (address.length < 10 || address.length > 600) throw new Error("Address value is not usable.");
        const prov = await currentProvenance(conn, projectId, "address");
        if (prov?.confidence === "verified") throw new Error("The project has a verified address; an indicative value cannot replace it.");
        if (!prov && c.address) throw new Error("The project has an address without recorded provenance; edit it on the project page instead.");
        await conn.query("UPDATE projects SET address = ? WHERE id = ?", [address, projectId]);
        await writeProvenance(conn, { projectId, field: "address", value: address, sourceId: src, sourceRef: url, retrievedAt: c.retrieved_at, userId });
        message = "Address saved (indicative).";
        break;
      }
      case "configuration":
      case "price": {
        const isConfig = c.kind === "configuration";
        const label = isConfig ? String(v.label ?? "") : "Price range";
        if (!/^[\w .+/-]{1,60}$/.test(label)) throw new Error("Configuration label is not usable.");
        const bedrooms = isConfig && Number.isFinite(Number(v.bedrooms)) ? Number(v.bedrooms) : null;
        const carpetMin = isConfig ? posInt(v.carpetSqftMin) : null;
        const carpetMax = isConfig ? posInt(v.carpetSqftMax) : null;
        const priceMin = posInt(v.priceMinInr);
        const priceMax = posInt(v.priceMaxInr);
        if (!isConfig && priceMin == null) throw new Error("Price value is not usable.");
        // Lower-confidence data never overwrites verified data.
        const [[verified]] = await conn.query<RowDataPacket[]>(
          isConfig
            ? "SELECT COUNT(*) n FROM project_configurations WHERE project_id = ? AND confidence = 'verified' AND label = ?"
            : "SELECT COUNT(*) n FROM project_configurations WHERE project_id = ? AND confidence = 'verified' AND price_min_inr IS NOT NULL",
          isConfig ? [projectId, label] : [projectId],
        );
        if (Number(verified.n) > 0) {
          throw new Error(isConfig ? `A verified "${label}" configuration exists; the indicative value is not added.` : "The project has verified prices; the indicative price is not added.");
        }
        const [[dup]] = await conn.query<RowDataPacket[]>(
          `SELECT COUNT(*) n FROM project_configurations WHERE project_id = ? AND label = ? AND source_ref = ?
              AND carpet_sqft_min <=> ? AND carpet_sqft_max <=> ? AND price_min_inr <=> ? AND price_max_inr <=> ?`,
          [projectId, label, url, carpetMin, carpetMax, priceMin, priceMax],
        );
        if (Number(dup.n) > 0) throw new Error("This exact row is already recorded from the same page.");
        await conn.query(
          `INSERT INTO project_configurations (project_id, label, bedrooms, carpet_sqft_min, carpet_sqft_max, price_min_inr, price_max_inr, confidence, source_id, source_ref, retrieved_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'indicative', ?, ?, ?)`,
          [projectId, label, bedrooms, carpetMin, carpetMax, priceMin, priceMax, src, url.slice(0, 1000), c.retrieved_at],
        );
        await refreshProjectPrice(conn, projectId);
        message = isConfig ? `${label} added (indicative).` : "Price added (indicative).";
        break;
      }
      case "location": {
        const lat = Number(v.lat);
        const lng = Number(v.lng);
        if (!(lat >= MMR.lat[0] && lat <= MMR.lat[1] && lng >= MMR.lng[0] && lng <= MMR.lng[1])) throw new Error("Location is outside the MMR area.");
        if (c.location_status === "verified") throw new Error("The project has a verified location; a lower-confidence candidate is not added.");
        if (c.district_id) {
          const [[b]] = await conn.query<RowDataPacket[]>("SELECT boundary g FROM geo_boundaries WHERE area_id = ?", [c.district_id]);
          if (b?.g && !pointInPolygon(lng, lat, JSON.parse(String(b.g)) as GeoJsonPolygonish)) {
            throw new Error("The point lies outside the project's district boundary.");
          }
        }
        await conn.query(
          `INSERT INTO location_candidates (project_id, lat, lng, method, score, evidence_json, source_id, source_ref)
           VALUES (?, ?, ?, 'geocoder', 0.60, ?, ?, ?)
           ON DUPLICATE KEY UPDATE id = id`,
          [projectId, lat, lng, JSON.stringify({ osmName: "Developer website (schema.org geo)", factId, snippet: c.evidence_snippet.slice(0, 300), postcodeMatch: null, candidatesForKey: 1, method: "developer_site" }), src, url.slice(0, 1000)],
        );
        message = "Sent to Location review as a candidate pin.";
        break;
      }
      case "rera_link": {
        const prov = await currentProvenance(conn, projectId, "official_page");
        if (prov?.confidence === "verified") throw new Error("The project already has a verified official page.");
        await writeProvenance(conn, { projectId, field: "official_page", value: { url, reraId: v.reraId ?? null }, sourceId: src, sourceRef: url, retrievedAt: c.retrieved_at, userId });
        message = "Official project page recorded (indicative).";
        break;
      }
      default:
        throw new Error("Unknown fact kind.");
    }
    await conn.query("UPDATE fact_candidates SET status = 'approved', reviewed_by = ?, reviewed_at = UTC_TIMESTAMP() WHERE id = ?", [userId, factId]);
    await audit(conn, userId, "enrichment.approve_fact", "project", String(projectId), { factId, kind: c.kind, value: v, sourceUrl: url });
    return { kind: c.kind, projectId, message };
  });
}

export async function rejectFact(factId: number, userId: number, note?: string): Promise<void> {
  await inTx(async (conn) => {
    const [res] = await conn.query<ResultSetHeader>(
      "UPDATE fact_candidates SET status = 'rejected', reviewed_by = ?, reviewed_at = UTC_TIMESTAMP(), review_note = ? WHERE id = ? AND status = 'pending'",
      [userId, note?.trim().slice(0, 500) || null, factId],
    );
    if (res.affectedRows === 0) throw new Error("Fact not found or already reviewed.");
    await audit(conn, userId, "enrichment.reject_fact", "fact_candidate", String(factId), { note: note?.trim() || null });
  });
}

export type FactRow = {
  id: number; projectId: number; projectName: string; projectSlug: string; kind: FactKind; value: Record<string, unknown>;
  evidence: string; sourceUrl: string; retrievedAt: string; matchMethod: string; matchedReraId: string | null; status: string;
  reviewedAt: string | null; reviewer: string | null; reviewNote: string | null; siteLabel: string | null;
};

/** Optional table filters (Admin → Enrichment). Absent filters = the previous behaviour. */
export type FactFilter = {
  q?: string; siteId?: number | null; method?: string | null; from?: string | null; to?: string | null;
  sort?: "project" | "retrieved" | null; dir?: "asc" | "desc";
};
export const FACT_FROM = `fact_candidates f JOIN projects p ON p.id = f.project_id
       LEFT JOIN users u ON u.id = f.reviewed_by LEFT JOIN developer_sites s ON s.id = f.site_id`;

/** WHERE (with ? params) for a fact list; shared by the page and the bulk action. */
export function factWhere(o: { status: string; kind: string | null } & FactFilter): Where {
  const w = new Where("f.status = ?", [o.status]);
  w.addIf(o.kind, "f.kind = ?", o.kind);
  w.addIf(o.siteId, "f.site_id = ?", o.siteId);
  w.addIf(o.method, "f.match_method = ?", o.method);
  w.search(["p.name", "f.matched_rera_id", "f.evidence_snippet", "f.source_url", "s.label"], o.q ?? "");
  w.dateRange("f.retrieved_at", o.from ?? null, o.to ?? null);
  return w;
}

export async function listFacts(o: { status: string; kind: string | null; page: number; size?: number } & FactFilter): Promise<{ rows: FactRow[]; total: number }> {
  const size = o.size ?? 50;
  const w = factWhere(o);
  const dir = o.dir === "asc" ? "ASC" : "DESC";
  const order = o.sort === "retrieved" ? `f.retrieved_at ${dir}, f.id` : o.sort === "project" ? `p.name ${dir}, f.kind, f.id` : "f.project_id, f.kind, f.id";
  const [[cnt]] = await pool().query<RowDataPacket[]>(`SELECT COUNT(*) n FROM ${FACT_FROM} WHERE ${w.sql}`, w.params);
  const rows = await query<{
    id: number; project_id: number; name: string; slug: string; kind: FactKind; value_json: string; evidence_snippet: string; source_url: string;
    retrieved_at: string; match_method: string; matched_rera_id: string | null; status: string; reviewed_at: string | null; email: string | null;
    review_note: string | null; label: string | null;
  }>(
    `SELECT f.id, f.project_id, p.name, p.slug, f.kind, f.value_json, f.evidence_snippet, f.source_url, f.retrieved_at, f.match_method,
            f.matched_rera_id, f.status, f.reviewed_at, COALESCE(u.email, u.phone) email, f.review_note, s.label
       FROM ${FACT_FROM}
      WHERE ${w.sql}
      ORDER BY ${order} LIMIT ? OFFSET ?`,
    [...w.params, size, (Math.max(1, o.page) - 1) * size],
  );
  return {
    total: Number(cnt.n),
    rows: rows.map((r) => ({
      id: Number(r.id), projectId: Number(r.project_id), projectName: r.name, projectSlug: r.slug, kind: r.kind, value: JSON.parse(r.value_json),
      evidence: r.evidence_snippet, sourceUrl: r.source_url, retrievedAt: r.retrieved_at, matchMethod: r.match_method, matchedReraId: r.matched_rera_id,
      status: r.status, reviewedAt: r.reviewed_at, reviewer: r.email, reviewNote: r.review_note, siteLabel: r.label,
    })),
  };
}

export async function factCounts(): Promise<Record<string, number>> {
  const rows = await query<{ status: string; n: number }>("SELECT status, COUNT(*) n FROM fact_candidates GROUP BY status");
  return Object.fromEntries(rows.map((r) => [r.status, Number(r.n)]));
}
