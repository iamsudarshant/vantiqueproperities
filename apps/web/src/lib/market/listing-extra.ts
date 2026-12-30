import "server-only";
import type { RowDataPacket } from "@/lib/pg-compat";
import { pool, query } from "../db";
import type { MarketExtract } from "./adapters";
import { hasSitePinSql, isAreaPin } from "../area-pin";

/**
 * What a portal page adds beyond market facts (Mumbai Property Exchange, owner permission 2026-12-17):
 *  - a location candidate (method 'portal_listing') for projects still without a pin. Applied by
 *    `npm run locations:auto-approve` like the OSM ones, shown as "Location indicative". A pin shared by several
 *    projects (a locality centroid, not a building) is scored low so it is never auto-applied;
 *  - empty project fields (address, PIN code, total units) filled, with field_provenance;
 *  - a review row in market_new_projects when the page's MahaRERA number is not in our register yet.
 * Photos, floor plans, videos and documents are downloaded separately (scripts/mpe-media.ts).
 */

export const PORTAL_PIN_SCORE = 0.75;
const SHARED_PIN_SCORE = 0.4;

let sourceIdCache: number | null = null;
async function mpeSourceId(): Promise<number> {
  if (sourceIdCache) return sourceIdCache;
  const [r] = await query<{ id: number }>("SELECT id FROM sources WHERE code = 'portal_mpe'");
  if (!r) throw new Error("sources.portal_mpe is missing: run npm run db:migrate (044).");
  sourceIdCache = Number(r.id);
  return sourceIdCache;
}

export type ExtraOutcome = { pin: "added" | "shared" | "exists" | "located" | "none"; filled: string[] };

export async function recordListingExtra(projectId: number, e: MarketExtract): Promise<ExtraOutcome> {
  const x = e.extra;
  const out: ExtraOutcome = { pin: "none", filled: [] };
  if (!x) return out;
  const sourceId = await mpeSourceId();
  const [p] = await query<{ location_status: string; location_accuracy_m: number | null; address: string | null; pincode: string | null; total_units: number | null }>(
    "SELECT location_status, location_accuracy_m, address, pincode, total_units FROM projects WHERE id = ?",
    [projectId],
  );
  if (!p) return out;

  if (x.lat != null && x.lng != null) {
    if (p.location_status !== "pending" && (p.location_status === "verified" || !isAreaPin(p.location_accuracy_m))) out.pin = "located";
    else {
      const [dup] = await query<{ n: number }>("SELECT COUNT(*) n FROM location_candidates WHERE project_id = ? AND source_ref = ?", [projectId, e.url]);
      if (Number(dup?.n) > 0) out.pin = "exists";
      else {
        // The same point on other projects' pages = a locality centroid, not this building.
        const [shared] = await query<{ n: number }>(
          "SELECT COUNT(DISTINCT project_id) n FROM location_candidates WHERE method = 'portal_listing' AND lat = ? AND lng = ? AND project_id <> ?",
          [x.lat, x.lng, projectId],
        );
        // Far from where our other projects in the same PIN code are (MPE has some mis-geocoded pages).
        const far = e.pincode ? await farFromPincode(x.lat, x.lng, e.pincode) : null;
        const isShared = Number(shared?.n) > 0 || (far != null && far > FAR_KM);
        if (isShared) {
          await pool().query("UPDATE location_candidates SET score = ? WHERE method = 'portal_listing' AND lat = ? AND lng = ? AND status = 'pending'", [SHARED_PIN_SCORE, x.lat, x.lng]);
        }
        await pool().query(
          `INSERT INTO location_candidates (project_id, lat, lng, method, score, evidence_json, source_id, source_ref)
           VALUES (?, ?, ?, 'portal_listing', ?, ?, ?, ?)`,
          [projectId, x.lat, x.lng, isShared ? SHARED_PIN_SCORE : PORTAL_PIN_SCORE, JSON.stringify({ portal: "Mumbai Property Exchange", name: e.name, locality: e.locality, address: x.streetAddress, shared: isShared }), sourceId, e.url],
        );
        out.pin = isShared ? "shared" : "added";
      }
    }
  }

  const fill: Array<[string, string | number]> = [];
  const addr = [x.streetAddress, e.locality].filter(Boolean).join(", ").slice(0, 500);
  if (!p.address && x.streetAddress) fill.push(["address", addr]);
  if (!p.pincode && e.pincode && /^4\d{5}$/.test(e.pincode)) fill.push(["pincode", e.pincode]);
  if (p.total_units == null && x.units != null) fill.push(["total_units", x.units]);
  for (const [field, value] of fill) {
    // Only while still empty (a concurrent staff edit wins).
    const [r] = await pool().query<import("@/lib/pg-compat").ResultSetHeader>(`UPDATE projects SET ${field} = ? WHERE id = ? AND ${field} IS NULL`, [value, projectId]);
    if (!r.affectedRows) continue;
    await pool().query(
      `INSERT INTO field_provenance (entity_type, entity_id, field_name, value_json, source_id, source_ref, retrieved_at, confidence)
       VALUES ('project', ?, ?, ?, ?, ?, UTC_TIMESTAMP(), 'indicative')`,
      [String(projectId), field, JSON.stringify(value), sourceId, e.url],
    );
    out.filled.push(field);
  }
  return out;
}

/** MahaRERA district prefixes inside MMR: Thane, Mumbai Suburban, Mumbai City, Raigad, Palghar. */
export const MMR_RERA_PREFIX = /^P(517|518|519|520|990)\d{2}/;

/** Pins farther than this from the PIN code's other located projects are not auto-applied. */
export const FAR_KM = 8;

/** Distance (km) from the centre of other located projects in the PIN code, or null with fewer than 2 of them. */
export async function farFromPincode(lat: number, lng: number, pincode: string): Promise<number | null> {
  const [r] = await query<{ clat: number | null; clng: number | null; n: number }>(
    `SELECT AVG(lat) clat, AVG(lng) clng, COUNT(*) n FROM projects p
      WHERE pincode = ? AND ${hasSitePinSql()} AND lat IS NOT NULL
        AND location_source_id <> (SELECT id FROM sources WHERE code = 'portal_mpe')`,
    [pincode],
  );
  if (!r || Number(r.n) < 2 || r.clat == null || r.clng == null) return null;
  const dy = lat - Number(r.clat);
  const dx = (lng - Number(r.clng)) * Math.cos((lat * Math.PI) / 180);
  return 111.2 * Math.sqrt(dx * dx + dy * dy);
}

/** True when the page's MahaRERA numbers are MMR ones and none is in our register (a project we do not have yet). */
export async function isUnknownRera(ids: string[]): Promise<boolean> {
  ids = ids.filter((x) => MMR_RERA_PREFIX.test(x));
  if (!ids.length) return false;
  const [r] = await pool().query<RowDataPacket[]>(`SELECT COUNT(*) n FROM rera_registrations WHERE rera_id IN (${ids.map(() => "?").join(",")})`, ids);
  return Number(r[0]?.n) === 0;
}

export async function recordNewProject(e: MarketExtract): Promise<void> {
  const x = e.extra;
  await pool().query(
    `INSERT INTO market_new_projects (rera_id, source_code, listing_url, name, developer, locality, street_address, pincode, lat, lng, price_min, price_max, configs, possession, units, image_url)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE listing_url = VALUES(listing_url), name = VALUES(name), developer = VALUES(developer), locality = VALUES(locality),
       street_address = VALUES(street_address), pincode = VALUES(pincode), lat = VALUES(lat), lng = VALUES(lng), price_min = VALUES(price_min),
       price_max = VALUES(price_max), configs = VALUES(configs), possession = VALUES(possession), units = VALUES(units), image_url = VALUES(image_url), last_seen = CURRENT_TIMESTAMP`,
    [
      e.reraIds[0], e.source, e.url.slice(0, 1000), e.name?.slice(0, 300) ?? null, e.developer?.slice(0, 300) ?? null, e.locality?.slice(0, 200) ?? null,
      x?.streetAddress?.slice(0, 500) ?? null, e.pincode?.slice(0, 10) ?? null, x?.lat ?? null, x?.lng ?? null, e.priceMin, e.priceMax,
      e.configs.map((c) => c.label).join(", ").slice(0, 300) || null, e.possession, x?.units ?? null, x?.images[0]?.slice(0, 1000) ?? null,
    ],
  );
}

export type NewProjectRow = {
  reraId: string; url: string; name: string | null; developer: string | null; locality: string | null; address: string | null; pincode: string | null;
  priceMin: number | null; priceMax: number | null; configs: string | null; possession: string | null; units: number | null; hasPin: boolean; lastSeen: string;
};

/** Pending new projects (MMR MahaRERA numbers we do not hold), newest first. */
export async function listNewProjects(limit = 50): Promise<{ rows: NewProjectRow[]; total: number }> {
  const rows = await query<Record<string, unknown>>(
    `SELECT rera_id, listing_url, name, developer, locality, street_address, pincode, price_min, price_max, configs, possession, units,
            lat IS NOT NULL has_pin, DATE_FORMAT(last_seen, '%Y-%m-%d') last_seen
       FROM market_new_projects WHERE status = 'pending' ORDER BY last_seen DESC, rera_id LIMIT ?`,
    [limit],
  );
  const [t] = await query<{ n: number }>("SELECT COUNT(*) n FROM market_new_projects WHERE status = 'pending'");
  const n = (v: unknown) => (v == null ? null : Number(v));
  const s = (v: unknown) => (v == null ? null : String(v));
  return {
    total: Number(t?.n ?? 0),
    rows: rows.map((r) => ({
      reraId: String(r.rera_id), url: String(r.listing_url), name: s(r.name), developer: s(r.developer), locality: s(r.locality), address: s(r.street_address),
      pincode: s(r.pincode), priceMin: n(r.price_min), priceMax: n(r.price_max), configs: s(r.configs), possession: s(r.possession), units: n(r.units),
      hasPin: !!Number(r.has_pin), lastSeen: String(r.last_seen),
    })),
  };
}

/** Dismiss a new-project row (audited). The collector does not re-open it. */
export async function dismissNewProject(reraId: string, userId: number): Promise<void> {
  const [r] = await pool().query<import("@/lib/pg-compat").ResultSetHeader>(
    "UPDATE market_new_projects SET status = 'dismissed', reviewed_by = ?, reviewed_at = UTC_TIMESTAMP() WHERE rera_id = ? AND status = 'pending'",
    [userId, reraId],
  );
  if (!r.affectedRows) throw new Error("That project is no longer pending.");
  await pool().query(
    "INSERT INTO audit_log (actor_id, action, entity_type, entity_id, diff_json) VALUES (?, 'market.new_project_dismiss', 'market_new_projects', ?, ?)",
    [userId, reraId, JSON.stringify({ reraId })],
  );
}
