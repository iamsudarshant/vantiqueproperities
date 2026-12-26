import "server-only";
/**
 * Agent H — ready-reckoner (ASR) rates. IGR Maharashtra is blocked_captcha for automated access (Index II search and
 * the online ASR tool), so rates are entered manually or imported as a CSV transcribed from the official publication,
 * always with a source reference. IGR Index II transactions are not collected.
 */
import type { PoolConnection, RowDataPacket } from "@/lib/pg-compat";
import { query } from "../db";
import { prepareReadyReckonerRows, validateReadyReckoner, type ReadyReckonerRow, type RowError } from "./parsers";
import { audit, inTransaction } from "./store";

async function upsertRate(conn: PoolConnection, r: ReadyReckonerRow, actorId: number | null): Promise<"inserted" | "updated"> {
  const [ex] = await conn.query<RowDataPacket[]>(
    "SELECT id FROM ready_reckoner_rates WHERE year = ? AND district = ? AND taluka <=> ? AND village <=> ? AND zone <=> ? LIMIT 1",
    [r.year, r.district, r.taluka, r.village, r.zone],
  );
  if (ex.length) {
    await conn.query("UPDATE ready_reckoner_rates SET rate_per_sqm = ?, source_ref = ?, entered_by = ? WHERE id = ?", [r.ratePerSqm, r.sourceRef, actorId, ex[0].id]);
    return "updated";
  }
  await conn.query(
    "INSERT INTO ready_reckoner_rates (year, district, taluka, village, zone, rate_per_sqm, source_ref, entered_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    [r.year, r.district, r.taluka, r.village, r.zone, r.ratePerSqm, r.sourceRef, actorId],
  );
  return "inserted";
}

export type RrImportResult = { dryRun: boolean; totalRows: number; valid: number; inserted: number; updated: number; errors: RowError[] };

export async function importReadyReckonerCsv(text: string, opts: { dryRun: boolean; actorId: number | null; fileName?: string }): Promise<RrImportResult> {
  const { rows, errors } = prepareReadyReckonerRows(text);
  const res: RrImportResult = { dryRun: opts.dryRun, totalRows: rows.length + errors.length, valid: rows.length, inserted: 0, updated: 0, errors };
  if (opts.dryRun || !rows.length) return res;
  await inTransaction(async (conn) => {
    for (const r of rows) {
      if ((await upsertRate(conn, r, opts.actorId)) === "inserted") res.inserted++;
      else res.updated++;
    }
    await audit(conn, opts.actorId, "sources.ready_reckoner_import", "ready_reckoner_rates", null, {
      file: opts.fileName ?? null, rows: res.totalRows, inserted: res.inserted, updated: res.updated, errors: errors.length,
    });
  });
  return res;
}

export async function addReadyReckonerRate(fields: Record<string, string>, actorId: number): Promise<"inserted" | "updated"> {
  const v = validateReadyReckoner(fields, 0);
  if (typeof v === "string") throw new Error(v);
  return inTransaction(async (conn) => {
    const r = await upsertRate(conn, v, actorId);
    await audit(conn, actorId, "sources.ready_reckoner_manual", "ready_reckoner_rates", null, { ...v, rowNum: undefined, result: r });
    return r;
  });
}

export async function latestRates(limit = 20) {
  return query<{ id: number; year: number; district: string; taluka: string | null; village: string | null; zone: string | null; rate_per_sqm: number; source_ref: string | null }>(
    "SELECT id, year, district, taluka, village, zone, rate_per_sqm, source_ref FROM ready_reckoner_rates ORDER BY id DESC LIMIT ?",
    [limit],
  );
}
