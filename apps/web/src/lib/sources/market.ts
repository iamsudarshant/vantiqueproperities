import "server-only";
/**
 * Agent F — market listings (DB side). Listing portals are policy_excluded: their terms forbid automated extraction,
 * so nothing here fetches a portal. Rows come only from a licensed feed supplied by the owner (CSV) or from manual
 * entry. A row is accepted only when its RERA number exists in the registry (the spec's "the listing shows the same
 * RERA number" rule; rera_verified_on_page = 1). Mismatches with the MahaRERA unit types go to conflict_log; the
 * registry value is never changed (MahaRERA wins).
 */
import type { PoolConnection, RowDataPacket } from "@/lib/pg-compat";
import { query } from "../db";
import { compareListing, type MarketConflict } from "./market-compare";
import { prepareListingRows, validateListing, type ListingRow, type RowError } from "./parsers";
import { cleanText } from "./csv";
import { audit, inTransaction, logConflict } from "./store";

export type ListingImportResult = {
  dryRun: boolean;
  totalRows: number;
  accepted: number;
  inserted: number;
  updated: number;
  rejected: { rowNum: number; error: string }[];
  conflicts: number;
  conflictsNew: number;
  conflictSamples: (MarketConflict & { reraId: string })[];
};

type Kind = "licensed_feed" | "manual";

async function upsertListing(conn: PoolConnection, r: ListingRow, kind: Kind, licenceRef: string | null): Promise<"inserted" | "updated"> {
  const [ex] = await conn.query<RowDataPacket[]>(
    "SELECT id FROM market_listings WHERE rera_id = ? AND portal = ? AND listing_url <=> ? AND config_label <=> ? AND source_kind = ? LIMIT 1",
    [r.reraId, r.portal, r.listingUrl, r.configLabel, kind],
  );
  const vals = [r.carpetSqftClaimed, r.priceMin, r.priceMax, r.pricePerSqft, r.possessionClaimed, r.amenities.length ? JSON.stringify(r.amenities) : null, licenceRef];
  if (ex.length) {
    await conn.query(
      `UPDATE market_listings SET carpet_sqft_claimed = ?, price_min = ?, price_max = ?, price_per_sqft = ?, possession_claimed = ?, amenities_json = ?,
              licence_ref = ?, rera_verified_on_page = 1, fetched_at = UTC_TIMESTAMP() WHERE id = ?`,
      [...vals, ex[0].id],
    );
    return "updated";
  }
  await conn.query(
    `INSERT INTO market_listings (rera_id, portal, listing_url, config_label, carpet_sqft_claimed, price_min, price_max, price_per_sqft,
                                  possession_claimed, amenities_json, licence_ref, source_kind, rera_verified_on_page, fetched_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, UTC_TIMESTAMP())`,
    [r.reraId, r.portal, r.listingUrl, r.configLabel, ...vals, kind],
  );
  return "inserted";
}

async function reraContext(conn: PoolConnection | null, reraId: string) {
  const run = <T,>(sql: string, p: unknown[]) => (conn ? conn.query<RowDataPacket[]>(sql, p).then(([r]) => r as T[]) : query<T & RowDataPacket>(sql, p));
  const [units, reg] = await Promise.all([
    run<{ apartment_type: string; carpet_area_sqft: number | null }>("SELECT apartment_type, carpet_area_sqft FROM rera_unit_types WHERE rera_id = ?", [reraId]),
    run<{ pc: string | null }>("SELECT DATE_FORMAT(proposed_completion,'%Y-%m-%d') pc FROM rera_registrations WHERE rera_id = ?", [reraId]),
  ]);
  return {
    reraId,
    unitTypes: units.map((u) => ({ apartmentType: u.apartment_type, carpetAreaSqft: u.carpet_area_sqft == null ? null : Number(u.carpet_area_sqft) })),
    proposedCompletion: reg[0]?.pc ?? null,
  };
}

/** Compare every listing of a registration with MahaRERA and log new conflicts. */
export async function compareAndLog(conn: PoolConnection | null, reraId: string): Promise<{ conflicts: (MarketConflict & { reraId: string })[]; newCount: number }> {
  const ctx = await reraContext(conn, reraId);
  const sql = "SELECT portal, config_label, carpet_sqft_claimed, possession_claimed, source_kind FROM market_listings WHERE rera_id = ?";
  const listings = conn ? ((await conn.query<RowDataPacket[]>(sql, [reraId]))[0]) : await query<RowDataPacket>(sql, [reraId]);
  const out: (MarketConflict & { reraId: string })[] = [];
  let newCount = 0;
  for (const l of listings) {
    const cs = compareListing(
      { portal: l.portal, configLabel: l.config_label, carpetSqftClaimed: l.carpet_sqft_claimed == null ? null : Number(l.carpet_sqft_claimed), possessionClaimed: l.possession_claimed },
      ctx,
    );
    for (const c of cs) {
      out.push({ ...c, reraId });
      const isNew = await logConflict(conn, {
        entity: "project", entityId: reraId, field: c.field, valueA: c.reraValue, sourceA: "maharera", valueB: c.listingValue,
        sourceB: `${l.source_kind}:${l.portal}`,
      });
      if (isNew) newCount++;
    }
  }
  return { conflicts: out, newCount };
}

/**
 * Import a licensed listing feed CSV. `licenceRef` (agreement / licence id) is required and stored on every row.
 */
export async function importListingFeed(
  text: string,
  opts: { dryRun: boolean; actorId: number | null; licenceRef: string; fileName?: string },
): Promise<ListingImportResult> {
  const licenceRef = cleanText(opts.licenceRef, 200);
  if (!licenceRef || licenceRef.length < 3) throw new Error("A licence / agreement reference for the feed is required. Portal data without a licence must not be imported.");
  const { rows, errors } = prepareListingRows(text);
  const ids = [...new Set(rows.map((r) => r.reraId))];
  const known = new Set<string>();
  for (let i = 0; i < ids.length; i += 1000) {
    const part = ids.slice(i, i + 1000);
    const found = await query<{ rera_id: string }>(`SELECT rera_id FROM rera_registrations WHERE rera_id IN (${part.map(() => "?").join(",")})`, part);
    found.forEach((f) => known.add(f.rera_id));
  }
  const rejected: RowError[] = [...errors];
  const accepted = rows.filter((r) => {
    if (known.has(r.reraId)) return true;
    rejected.push({ rowNum: r.rowNum, error: `rera_no ${r.reraId} does not match any registration: listing not accepted` });
    return false;
  });
  rejected.sort((a, b) => a.rowNum - b.rowNum);
  const res: ListingImportResult = {
    dryRun: opts.dryRun, totalRows: rows.length + errors.length, accepted: accepted.length, inserted: 0, updated: 0, rejected, conflicts: 0, conflictsNew: 0, conflictSamples: [],
  };
  if (opts.dryRun) {
    // Preview conflicts without writing.
    const byRera = new Map<string, ListingRow[]>();
    accepted.forEach((r) => byRera.set(r.reraId, [...(byRera.get(r.reraId) ?? []), r]));
    for (const [reraId, ls] of byRera) {
      const ctx = await reraContext(null, reraId);
      for (const l of ls) {
        const cs = compareListing(l, ctx);
        res.conflicts += cs.length;
        for (const c of cs) if (res.conflictSamples.length < 100) res.conflictSamples.push({ ...c, reraId });
      }
    }
    return res;
  }
  await inTransaction(async (conn) => {
    for (const r of accepted) {
      if ((await upsertListing(conn, r, "licensed_feed", licenceRef)) === "inserted") res.inserted++;
      else res.updated++;
    }
    for (const reraId of new Set(accepted.map((r) => r.reraId))) {
      const c = await compareAndLog(conn, reraId);
      res.conflicts += c.conflicts.length;
      res.conflictsNew += c.newCount;
      for (const x of c.conflicts) if (res.conflictSamples.length < 100) res.conflictSamples.push(x);
    }
    await audit(conn, opts.actorId, "sources.listing_feed_import", "market_listings", null, {
      file: opts.fileName ?? null, licenceRef, rows: res.totalRows, accepted: res.accepted, inserted: res.inserted, updated: res.updated,
      rejected: rejected.length, conflictsNew: res.conflictsNew,
    });
  });
  return res;
}

/** One manually entered listing (an editor read it on a page they may consult; source_kind = 'manual'). */
export async function addManualListing(fields: Record<string, string>, actorId: number): Promise<{ conflicts: number }> {
  const v = validateListing(fields, 0);
  if (typeof v === "string") throw new Error(v);
  if (!v.listingUrl) throw new Error("The listing URL is required for a manual entry (it is the cited source).");
  const [reg] = await query<{ rera_id: string }>("SELECT rera_id FROM rera_registrations WHERE rera_id = ?", [v.reraId]);
  if (!reg) throw new Error(`${v.reraId} does not match any registration.`);
  return inTransaction(async (conn) => {
    await upsertListing(conn, v, "manual", null);
    const c = await compareAndLog(conn, v.reraId);
    await audit(conn, actorId, "sources.listing_manual", "project", v.reraId, { portal: v.portal, url: v.listingUrl, config: v.configLabel, conflictsNew: c.newCount });
    return { conflicts: c.conflicts.length };
  });
}

export async function listingCounts(): Promise<{ total: number; licensed: number; manual: number; registrations: number }> {
  const [r] = await query<{ total: number; licensed: number; manual: number; regs: number }>(
    `SELECT COUNT(*) total, COALESCE(SUM(source_kind = 'licensed_feed'),0) licensed, COALESCE(SUM(source_kind = 'manual'),0) manual, COUNT(DISTINCT rera_id) regs
       FROM market_listings`,
  );
  return { total: Number(r.total), licensed: Number(r.licensed), manual: Number(r.manual), registrations: Number(r.regs) };
}
