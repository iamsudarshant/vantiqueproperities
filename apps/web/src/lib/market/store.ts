import "server-only";
/**
 * Market data (DB side): manual capture, automated portal rows, public price selection, admin overview.
 * docs/MARKET_DATA.md. Nothing here fetches the network.
 *
 *  - Manual entries: one "entry group" per save (a summary row with config_label NULL + one row per configuration).
 *    Saved with extraction_method 'manual', the citing URL, the date the page was read, the actor (entered_by + audit_log).
 *  - Automated rows (Housiey / MPE): confidence portal_claim, replaced per page URL on re-collection; they never touch
 *    manual, licensed or verified data. Housiey rows are public (owner decision 2026-11-17, lowest rank); MPE rows are not.
 *  - Public price: lib/market/best.ts over staff configurations (project_configurations) and public manual entries;
 *    cached in project_public_price for the map card.
 */
import { createHash, randomUUID } from "node:crypto";
import type { PoolConnection, RowDataPacket } from "@/lib/pg-compat";
import { likeEscape } from "../admin-filters";
import { pool, query } from "../db";
import { compareAndLog } from "../sources/market";
import { audit, inTransaction } from "../sources/store";
import type { MarketExtract } from "./adapters";
import { bestPublicPrice, type PriceCandidate, type PublicBasis, type PublicPrice } from "./best";
import type { MarketMatch } from "./match";
import { areaToSqft, mergeConfigs, parseConfigLabel, parsePossession, parsePriceInr, type ConfigFact } from "./parse";
import { AUTOMATED_PUBLIC_CODES, checkManualSource, formatDay, hostOf, marketSource, priceLabel } from "./sources";

type Exec = PoolConnection | null;
const run = async <T,>(conn: Exec, sql: string, params: unknown[] = []): Promise<T[]> =>
  conn ? ((await conn.query<RowDataPacket[]>(sql, params))[0] as T[]) : ((await query<RowDataPacket>(sql, params)) as T[]);

/* ------------------------------------------------------------------------------------------------ */
/* Public price                                                                                      */
/* ------------------------------------------------------------------------------------------------ */

type ConfigRow = {
  label: string; bedrooms: number | null; carpet_sqft_min: number | null; carpet_sqft_max: number | null; price_min_inr: number | null; price_max_inr: number | null;
  confidence: string; source_ref: string | null; day: string; skind: string; sname: string;
  /** Staff only: selected only when the caller is staff (getProjectMarket(id, { staff: true })). */
  sellable_price_inr?: number | null;
};
type ListingRow = {
  id: number; entry_group: string | null; source_code: string | null; portal: string; listing_url: string | null; config_label: string | null;
  carpet_sqft_min: number | null; carpet_sqft_max: number | null; carpet_sqft_claimed: number | null; price_min: number | null; price_max: number | null;
  price_basis: "all_inclusive" | "base" | "unknown"; price_on_request: number; possession_claimed: string | null; confidence: string | null;
  extraction_method: string | null; display_public: number; source_kind: string; day: string; fetched: string; notes: string | null;
  rera_verified_on_page: number; match_method: string | null; entered_by_email: string | null;
};

const n = (v: unknown): number | null => (v == null ? null : Number(v));

function configBasis(r: ConfigRow): PublicBasis {
  if (r.confidence === "verified") return "verified";
  if (r.skind === "developer_site") return "developer_claim";
  return "staff_cited";
}

const LISTING_COLS = `l.id, l.entry_group, l.source_code, l.portal, l.listing_url, l.config_label, l.carpet_sqft_min, l.carpet_sqft_max, l.carpet_sqft_claimed,
  l.price_min, l.price_max, l.price_basis, l.price_on_request, l.possession_claimed, l.confidence, l.extraction_method, l.display_public, l.source_kind,
  DATE_FORMAT(COALESCE(l.observed_on, l.fetched_at), '%Y-%m-%d') AS day, DATE_FORMAT(l.fetched_at, '%Y-%m-%d %H:%i') fetched, l.notes,
  l.rera_verified_on_page, l.match_method, COALESCE(u.email, u.phone) entered_by_email`;

async function loadConfigs(conn: Exec, projectId: number, withSellable = false): Promise<ConfigRow[]> {
  return run<ConfigRow>(
    conn,
    `SELECT c.label, c.bedrooms, c.carpet_sqft_min, c.carpet_sqft_max, c.price_min_inr, c.price_max_inr, c.confidence, c.source_ref,${withSellable ? " c.sellable_price_inr," : ""}
            DATE_FORMAT(c.retrieved_at, '%Y-%m-%d') AS day, s.kind skind, s.name sname
       FROM project_configurations c JOIN sources s ON s.id = c.source_id WHERE c.project_id = ? ORDER BY c.bedrooms, c.label`,
    [projectId],
  );
}

/**
 * Rows that may be shown publicly: verified / developer / cited manual entries marked public, and AUTOMATED rows of a
 * source the owner cleared for display (Housiey, decision 2026-11-17). Bind AUTOMATED_PUBLIC_CODES() after it.
 */
const PUBLIC_LISTING_SQL = `((l.display_public = 1 AND l.confidence IN ('verified','developer_claim','manual_cited'))
   OR (l.source_kind = 'automated' AND l.source_code IN (${AUTOMATED_PUBLIC_CODES().map(() => "?").join(",") || "NULL"})))`;

/** Public basis of one market row, or null when it may not be shown. */
function listingBasis(l: Pick<ListingRow, "confidence" | "display_public" | "source_kind" | "source_code">): PublicBasis | null {
  if (l.source_kind === "automated") return l.source_code && marketSource(l.source_code)?.automatedPublic ? "portal_listed" : null;
  if (!l.display_public) return null;
  return l.confidence === "verified" || l.confidence === "developer_claim" || l.confidence === "manual_cited" ? l.confidence : null;
}

async function loadListings(conn: Exec, projectId: number, publicOnly: boolean): Promise<ListingRow[]> {
  return run<ListingRow>(
    conn,
    `SELECT ${LISTING_COLS}
       FROM market_listings l JOIN rera_registrations r ON r.rera_id = l.rera_id LEFT JOIN users u ON u.id = l.entered_by
      WHERE r.project_id = ? ${publicOnly ? `AND ${PUBLIC_LISTING_SQL}` : ""}
      ORDER BY l.fetched_at DESC, l.id`,
    publicOnly ? [projectId, ...AUTOMATED_PUBLIC_CODES()] : [projectId],
  );
}

const sourceName = (r: Pick<ListingRow, "source_code" | "portal">) => (r.source_code ? marketSource(r.source_code)?.name : null) ?? r.portal;

function candidates(configs: ConfigRow[], listings: ListingRow[]): PriceCandidate[] {
  const out: PriceCandidate[] = [];
  for (const c of configs) {
    const basis = configBasis(c);
    const url = c.source_ref && /^https?:\/\//.test(c.source_ref) ? c.source_ref : null;
    out.push({
      basis, group: `cfg:${c.source_ref ?? ""}|${c.day}`, priceMin: n(c.price_min_inr), priceMax: n(c.price_max_inr),
      sourceName: basis === "developer_claim" ? `Developer website${url ? ` (${hostOf(url)})` : ""}` : c.sname, sourceUrl: url, asOf: c.day,
    });
  }
  for (const l of listings) {
    const basis = listingBasis(l);
    if (!basis) continue;
    out.push({
      basis, group: `ml:${l.entry_group ?? l.id}`, priceMin: n(l.price_min), priceMax: n(l.price_max), sourceName: sourceName(l), sourceUrl: l.listing_url,
      asOf: l.day, priceBasis: l.price_basis,
    });
  }
  return out;
}

/** Recompute and cache the best public price of one project (map card). */
export async function refreshPublicPrice(conn: Exec, projectId: number): Promise<PublicPrice | null> {
  const [configs, listings] = await Promise.all([loadConfigs(conn, projectId), loadListings(conn, projectId, true)]);
  const best = bestPublicPrice(candidates(configs, listings));
  const exec = conn ?? pool();
  // Until migration 020 is applied the cache column cannot hold 'portal_listed': the project page still shows the
  // price (computed live); the map card falls back to projects.* until then.
  if (!best || (best.basis === "portal_listed" && !(await cacheSupportsPortalListed()))) {
    await exec.query("DELETE FROM project_public_price WHERE project_id = ?", [projectId]);
    return null;
  }
  await exec.query(
    `INSERT INTO project_public_price (project_id, price_min_inr, price_max_inr, basis, source_name, source_url, as_of, price_basis, project_price_snapshot)
     SELECT ?, ?, ?, ?, ?, ?, ?, ?, p.price_min_inr FROM projects p WHERE p.id = ?
     ON DUPLICATE KEY UPDATE price_min_inr = VALUES(price_min_inr), price_max_inr = VALUES(price_max_inr), basis = VALUES(basis), source_name = VALUES(source_name),
       source_url = VALUES(source_url), as_of = VALUES(as_of), price_basis = VALUES(price_basis), project_price_snapshot = VALUES(project_price_snapshot), refreshed_at = CURRENT_TIMESTAMP`,
    [projectId, best.priceMin, best.priceMax, best.basis, best.sourceName.slice(0, 200), best.sourceUrl?.slice(0, 1000) ?? null, best.asOf, best.priceBasis, projectId],
  );
  return best;
}

let portalListedOk: boolean | null = null;
async function cacheSupportsPortalListed(): Promise<boolean> {
  if (portalListedOk == null) {
    const [r] = await query<{ t: string }>(
      // ENUM columns became varchar + CHECK on PostgreSQL: read the allowed values from the CHECK definition.
      `SELECT COALESCE(string_agg(pg_get_constraintdef(c.oid), ' '), '') t
         FROM pg_constraint c
        WHERE c.conrelid = to_regclass('project_public_price') AND c.contype = 'c'
          AND pg_get_constraintdef(c.oid) ILIKE '%basis%'`,
    );
    portalListedOk = !!r && r.t.includes("portal_listed");
  }
  return portalListedOk;
}

/** Refresh every project that has a priced configuration or a public market entry (npm run market:refresh). */
export async function refreshAllPublicPrices(): Promise<{ projects: number; priced: number; byBasis: Record<string, number> }> {
  // Keep display_public in step with the source policy for automated rows (e.g. rows collected before a policy change).
  const codes = AUTOMATED_PUBLIC_CODES();
  await pool().query(
    `UPDATE market_listings SET display_public = IF(source_code IN (${codes.map(() => "?").join(",") || "NULL"}), 1, 0) WHERE source_kind = 'automated'`,
    codes,
  );
  const ids = await query<{ id: number }>(
    `SELECT DISTINCT project_id id FROM project_configurations WHERE price_min_inr IS NOT NULL
     UNION SELECT DISTINCT r.project_id FROM market_listings l JOIN rera_registrations r ON r.rera_id = l.rera_id WHERE ${PUBLIC_LISTING_SQL}
     UNION SELECT project_id FROM project_public_price`,
    codes,
  );
  const byBasis: Record<string, number> = {};
  let priced = 0;
  for (const { id } of ids) {
    if (id == null) continue;
    const b = await refreshPublicPrice(null, Number(id));
    if (b) {
      priced++;
      byBasis[b.basis] = (byBasis[b.basis] ?? 0) + 1;
    }
  }
  return { projects: ids.length, priced, byBasis };
}

/* ------------------------------------------------------------------------------------------------ */
/* Project page                                                                                      */
/* ------------------------------------------------------------------------------------------------ */

export type MarketConfigRow = {
  label: string;
  carpetMin: number | null;
  carpetMax: number | null;
  priceMin: number | null;
  priceMax: number | null;
  basis: PublicBasis;
  /** "Developer-published price, 12 Nov 2026", "MahaRERA filing", "Housiey, checked 13 Nov 2026" */
  sourceLabel: string;
  sourceUrl: string | null;
  asOf: string | null;
  /** Sellable price (whole rupees). Present ONLY for staff viewers; undefined on every public response. */
  sellablePrice?: number | null;
};

export type ProjectMarket = {
  price: PublicPrice | null;
  priceOnRequest: { sourceName: string; sourceUrl: string | null; asOf: string } | null;
  possession: { value: string; sourceLabel: string; sourceUrl: string | null } | null;
  configurations: MarketConfigRow[];
  /** MahaRERA unit types grouped by configuration (carpet as filed). */
  reraConfigurations: Array<{ label: string; carpetMin: number | null; carpetMax: number | null; units: number | null }>;
};

/** Everything the public project page may show (verified, developer-published and cited public entries only). */
export async function getProjectMarket(projectId: number, opts: { staff?: boolean } = {}): Promise<ProjectMarket> {
  const [configs, listings, units] = await Promise.all([
    loadConfigs(null, projectId, !!opts.staff),
    loadListings(null, projectId, true),
    query<{ apartment_type: string; carpet_area_sqft: number | null; total_units: number | null }>(
      `SELECT u.apartment_type, u.carpet_area_sqft, u.total_units FROM rera_unit_types u JOIN rera_registrations r ON r.rera_id = u.rera_id WHERE r.project_id = ?`,
      [projectId],
    ),
  ]);
  const price = bestPublicPrice(candidates(configs, listings));

  const rows: MarketConfigRow[] = configs.map((c) => {
    const basis = configBasis(c);
    const url = c.source_ref && /^https?:\/\//.test(c.source_ref) ? c.source_ref : null;
    return {
      label: c.label, carpetMin: n(c.carpet_sqft_min), carpetMax: n(c.carpet_sqft_max), priceMin: n(c.price_min_inr), priceMax: n(c.price_max_inr),
      basis, sourceLabel: priceLabel(basis, c.sname, c.day), sourceUrl: url, asOf: c.day,
      ...(opts.staff ? { sellablePrice: n(c.sellable_price_inr ?? null) } : {}),
    };
  });
  // Latest public entry group per source.
  const latestGroup = new Map<string, string>();
  for (const l of listings) {
    const key = l.source_code ?? l.portal;
    if (!latestGroup.has(key)) latestGroup.set(key, l.entry_group ?? String(l.id));
  }
  const current = listings.filter((l) => latestGroup.get(l.source_code ?? l.portal) === (l.entry_group ?? String(l.id)));
  for (const l of current) {
    if (!l.config_label) continue;
    const basis = listingBasis(l);
    if (!basis) continue;
    rows.push({
      label: l.config_label, carpetMin: n(l.carpet_sqft_min ?? l.carpet_sqft_claimed), carpetMax: n(l.carpet_sqft_max), priceMin: n(l.price_min), priceMax: n(l.price_max),
      basis, sourceLabel: priceLabel(basis, sourceName(l), l.day), sourceUrl: l.listing_url, asOf: l.day,
    });
  }
  const order: Record<PublicBasis, number> = { verified: 0, developer_claim: 1, staff_cited: 2, manual_cited: 3, portal_listed: 4 };
  rows.sort((a, b) => (parseConfigLabel(a.label)?.bedrooms ?? 99) - (parseConfigLabel(b.label)?.bedrooms ?? 99) || order[a.basis] - order[b.basis] || a.label.localeCompare(b.label));

  const summary = current.filter((l) => !l.config_label);
  const req = !price ? summary.find((l) => l.price_on_request) : undefined;
  const poss = summary.find((l) => l.possession_claimed && /^(?:\d{4}-\d{2}|ready)$/.test(l.possession_claimed));

  const byType = new Map<string, { label: string; min: number | null; max: number | null; units: number | null }>();
  for (const u of units) {
    const label = parseConfigLabel(u.apartment_type)?.label ?? u.apartment_type.trim();
    const a = n(u.carpet_area_sqft);
    const cur = byType.get(label) ?? { label, min: null, max: null, units: null };
    if (a != null) {
      cur.min = cur.min == null ? a : Math.min(cur.min, a);
      cur.max = cur.max == null ? a : Math.max(cur.max, a);
    }
    if (u.total_units != null) cur.units = (cur.units ?? 0) + Number(u.total_units);
    byType.set(label, cur);
  }
  const reraConfigurations = [...byType.values()]
    .filter((t) => parseConfigLabel(t.label))
    .map((t) => ({ label: t.label, carpetMin: t.min == null ? null : Math.round(t.min), carpetMax: t.max == null || Math.round(t.max) === Math.round(t.min ?? -1) ? null : Math.round(t.max), units: t.units }))
    .sort((a, b) => (parseConfigLabel(a.label)?.bedrooms ?? 99) - (parseConfigLabel(b.label)?.bedrooms ?? 99));

  return {
    price,
    priceOnRequest: req ? { sourceName: sourceName(req), sourceUrl: req.listing_url, asOf: req.day } : null,
    possession: poss ? { value: poss.possession_claimed!, sourceLabel: `${sourceName(poss)}, ${formatDay(poss.day)}`, sourceUrl: poss.listing_url } : null,
    configurations: rows,
    reraConfigurations,
  };
}

/* ------------------------------------------------------------------------------------------------ */
/* Manual capture                                                                                    */
/* ------------------------------------------------------------------------------------------------ */

export type ManualConfigInput = { label: string; carpetMin: string; carpetMax: string; unit: "sqft" | "sqm"; priceMin: string; priceMax: string };
export type ManualEntryInput = {
  projectId: number;
  sourceCode: string;
  sourceUrl: string;
  observedOn: string;
  priceMin: string;
  priceMax: string;
  priceOnRequest: boolean;
  priceBasis: string;
  possession: string;
  notes: string;
  configs: ManualConfigInput[];
  reraShownOnPage: boolean;
  confirmed: boolean;
};

function money(label: string, s: string): number | null {
  const t = s.trim();
  if (!t) return null;
  const p = parsePriceInr(/^\d+(?:\.\d+)?$/.test(t.replace(/,/g, "")) ? t.replace(/,/g, "") : t);
  if (!p || p.kind !== "value") throw new Error(`${label}: "${t}" is not a price (e.g. 85 L, 1.25 Cr or 12500000; ₹5 L – ₹500 Cr).`);
  if (p.max != null) throw new Error(`${label}: enter one value, not a range.`);
  return p.min;
}

export type ValidatedEntry = {
  source: NonNullable<ReturnType<typeof marketSource>>;
  url: string;
  observedOn: string;
  priceMin: number | null;
  priceMax: number | null;
  priceOnRequest: boolean;
  priceBasis: "all_inclusive" | "base" | "unknown";
  possession: string | null;
  notes: string | null;
  configs: ConfigFact[];
};

/** Validate a manual entry without touching the DB (exported for tests and the form's error messages). */
export function validateManualEntry(i: ManualEntryInput, today = new Date().toISOString().slice(0, 10)): ValidatedEntry {
  if (!i.confirmed) throw new Error("Confirm that you read these values on the source page yourself.");
  const src = checkManualSource(i.sourceCode, i.sourceUrl.trim());
  if (typeof src === "string") throw new Error(src);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(i.observedOn) || i.observedOn > today || i.observedOn < "2015-01-01") throw new Error("Date read: a date on or before today.");
  const priceMin = money("Price from", i.priceMin);
  const priceMax = money("Price to", i.priceMax);
  if (priceMax != null && priceMin == null) throw new Error("Enter \"Price from\" when you enter \"Price to\".");
  if (priceMin != null && priceMax != null && priceMax < priceMin) throw new Error("\"Price to\" is lower than \"Price from\".");
  if (i.priceOnRequest && priceMin != null) throw new Error("Either a price or \"price on request\", not both.");
  const possession = i.possession.trim() ? parsePossession(i.possession) : null;
  if (i.possession.trim() && !possession) throw new Error(`Possession "${i.possession}" is not a month (e.g. Dec 2027) or "Ready to move".`);
  const configs: ConfigFact[] = [];
  i.configs.forEach((c, k) => {
    const empty = !c.label.trim() && !c.carpetMin.trim() && !c.carpetMax.trim() && !c.priceMin.trim() && !c.priceMax.trim();
    if (empty) return;
    const row = `Configuration ${k + 1}`;
    const cfg = parseConfigLabel(c.label);
    if (!cfg) throw new Error(`${row}: "${c.label}" is not a home configuration (e.g. 1 RK, 2 BHK, 2.5 BHK, Studio).`);
    const cMin = areaToSqft(c.carpetMin, c.unit);
    const cMax = areaToSqft(c.carpetMax, c.unit);
    if (c.carpetMin.trim() && cMin == null) throw new Error(`${row}: carpet "${c.carpetMin}" is not a plausible area (100–20,000 sq ft).`);
    if (c.carpetMax.trim() && cMax == null) throw new Error(`${row}: carpet "${c.carpetMax}" is not a plausible area (100–20,000 sq ft).`);
    if (cMax != null && cMin == null) throw new Error(`${row}: enter the smaller carpet area first.`);
    if (cMin != null && cMax != null && cMax < cMin) throw new Error(`${row}: carpet "to" is smaller than "from".`);
    const pMin = money(`${row} price from`, c.priceMin);
    const pMax = money(`${row} price to`, c.priceMax);
    if (pMax != null && pMin == null) throw new Error(`${row}: enter "price from" first.`);
    if (pMin != null && pMax != null && pMax < pMin) throw new Error(`${row}: price "to" is lower than "from".`);
    configs.push({ ...cfg, carpetMinSqft: cMin, carpetMaxSqft: cMax === cMin ? null : cMax, priceMin: pMin, priceMax: pMax === pMin ? null : pMax });
  });
  if (new Set(configs.map((c) => c.label)).size !== configs.length) throw new Error("Each configuration may appear once (use the carpet range for variants).");
  if (priceMin == null && !i.priceOnRequest && !possession && !configs.length) throw new Error("Enter at least one fact: a price, \"price on request\", a configuration or possession.");
  const basis = ["all_inclusive", "base"].includes(i.priceBasis) ? (i.priceBasis as "all_inclusive" | "base") : "unknown";
  const notes = i.notes.trim().slice(0, 1000) || null;
  return { source: src, url: i.sourceUrl.trim(), observedOn: i.observedOn, priceMin, priceMax: priceMax === priceMin ? null : priceMax, priceOnRequest: i.priceOnRequest, priceBasis: basis, possession, notes, configs };
}

async function projectRera(conn: Exec, projectId: number): Promise<{ reraId: string; name: string }> {
  const [r] = await run<{ rera_id: string; name: string }>(
    conn,
    "SELECT r.rera_id, p.name FROM rera_registrations r JOIN projects p ON p.id = r.project_id WHERE r.project_id = ? ORDER BY r.registration_date, r.rera_id LIMIT 1",
    [projectId],
  );
  if (!r) throw new Error("Project not found (or it has no MahaRERA registration).");
  return { reraId: r.rera_id, name: r.name };
}

const INSERT_COLS = `(rera_id, portal, source_code, entry_group, listing_url, config_label, carpet_sqft_claimed, carpet_sqft_min, carpet_sqft_max,
  price_min, price_max, price_basis, price_on_request, possession_claimed, source_kind, confidence, extraction_method, display_public,
  rera_verified_on_page, match_method, match_score, fetched_at, observed_on, evidence_json, notes, entered_by)`;
const INSERT_SQL = `INSERT INTO market_listings ${INSERT_COLS} VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

type InsertRow = {
  reraId: string; portal: string; sourceCode: string; group: string; url: string; config: string | null; carpetMin: number | null; carpetMax: number | null;
  priceMin: number | null; priceMax: number | null; priceBasis: string; onRequest: boolean; possession: string | null; kind: "manual" | "automated";
  confidence: string; method: string; isPublic: boolean; reraOnPage: boolean; matchMethod: string; matchScore: number; fetchedAt: string | null;
  observedOn: string | null; evidence: string[] | null; notes: string | null; enteredBy: number | null;
};

async function insertRow(conn: PoolConnection, r: InsertRow) {
  await conn.query(INSERT_SQL, [
    r.reraId, r.portal.slice(0, 80), r.sourceCode, r.group, r.url.slice(0, 1000), r.config, r.carpetMin, r.carpetMin, r.carpetMax, r.priceMin, r.priceMax,
    r.priceBasis, r.onRequest ? 1 : 0, r.possession, r.kind, r.confidence, r.method, r.isPublic ? 1 : 0, r.reraOnPage ? 1 : 0, r.matchMethod, r.matchScore,
    r.fetchedAt ?? new Date().toISOString().slice(0, 19).replace("T", " "), r.observedOn, r.evidence ? JSON.stringify(r.evidence) : null, r.notes, r.enteredBy,
  ]);
}

/** Save one manual capture (summary row + one row per configuration) and refresh the public price. */
export async function saveManualEntry(i: ManualEntryInput, actorId: number): Promise<{ group: string; rows: number; isPublic: boolean; conflicts: number; price: PublicPrice | null }> {
  const v = validateManualEntry(i);
  const group = `manual:${randomUUID()}`;
  return inTransaction(async (conn) => {
    const { reraId } = await projectRera(conn, i.projectId);
    const [cMin, cMax] = span(v.configs.flatMap((c) => [c.carpetMinSqft, c.carpetMaxSqft]));
    const base = {
      reraId, portal: v.source.name, sourceCode: v.source.code, group, url: v.url, kind: "manual" as const, confidence: v.source.manualConfidence,
      method: "manual", isPublic: v.source.publicDisplay, reraOnPage: i.reraShownOnPage, matchMethod: "manual_pick", matchScore: 1, fetchedAt: null,
      observedOn: v.observedOn, evidence: null, enteredBy: actorId, priceBasis: v.priceBasis,
    };
    await insertRow(conn, {
      ...base, config: null, carpetMin: cMin, carpetMax: cMax, priceMin: v.priceMin, priceMax: v.priceMax, onRequest: v.priceOnRequest,
      possession: v.possession, notes: v.notes,
    });
    for (const c of v.configs) {
      await insertRow(conn, {
        ...base, config: c.label, carpetMin: c.carpetMinSqft, carpetMax: c.carpetMaxSqft, priceMin: c.priceMin, priceMax: c.priceMax, onRequest: false,
        possession: null, notes: null,
      });
    }
    const cmp = await compareAndLog(conn, reraId);
    await audit(conn, actorId, "market.manual_entry", "project", i.projectId, {
      group, rera: reraId, source: v.source.code, url: v.url, observedOn: v.observedOn, priceMin: v.priceMin, priceMax: v.priceMax,
      onRequest: v.priceOnRequest, priceBasis: v.priceBasis, possession: v.possession, configs: v.configs.length, public: v.source.publicDisplay,
      confidence: v.source.manualConfidence, conflictsNew: cmp.newCount,
    });
    const price = await refreshPublicPrice(conn, i.projectId);
    return { group, rows: 1 + v.configs.length, isPublic: v.source.publicDisplay, conflicts: cmp.conflicts.length, price };
  });
}

/** Withdraw a manual entry (entered by mistake). The audit log keeps what was removed. */
export async function withdrawManualEntry(group: string, actorId: number, reason: string): Promise<{ projectId: number }> {
  if (!/^manual:[0-9a-f-]{36}$/.test(group)) throw new Error("Unknown entry.");
  if (reason.trim().length < 3) throw new Error("Give a short reason.");
  return inTransaction(async (conn) => {
    const rows = await run<ListingRow & { project_id: number }>(
      conn,
      `SELECT ${LISTING_COLS}, r.project_id FROM market_listings l JOIN rera_registrations r ON r.rera_id = l.rera_id LEFT JOIN users u ON u.id = l.entered_by
        WHERE l.entry_group = ? AND l.source_kind = 'manual'`,
      [group],
    );
    if (!rows.length) throw new Error("Entry not found (already withdrawn?).");
    await conn.query("DELETE FROM market_listings WHERE entry_group = ? AND source_kind = 'manual'", [group]);
    const projectId = Number(rows[0].project_id);
    await audit(conn, actorId, "market.manual_withdraw", "project", projectId, { group, reason: reason.trim().slice(0, 500), rows: rows.map((r) => ({ ...r, project_id: undefined })) });
    await refreshPublicPrice(conn, projectId);
    return { projectId };
  });
}

function span(vals: (number | null)[]): [number | null, number | null] {
  const v = vals.filter((x): x is number => x != null);
  if (!v.length) return [null, null];
  const mn = Math.min(...v);
  const mx = Math.max(...v);
  return [mn, mx === mn ? null : mx];
}

/* ------------------------------------------------------------------------------------------------ */
/* Automated rows (Housiey / MPE)                                                                    */
/* ------------------------------------------------------------------------------------------------ */

export const autoGroup = (source: string, url: string) => `auto:${source}:${createHash("sha256").update(url).digest("hex").slice(0, 24)}`;

/**
 * Replace the automated rows of one page (same source + URL) with a fresh extraction. Never touches manual,
 * licensed or verified rows. Automated rows are portal_claim; public only for owner-cleared sources (Housiey).
 */
export async function upsertAutomated(e: MarketExtract, m: Extract<MarketMatch, { ok: true }>, fetchedAt: string): Promise<{ rows: number; replaced: number }> {
  const group = autoGroup(e.source, e.url);
  return inTransaction(async (conn) => {
    const [del] = await conn.query<import("@/lib/pg-compat").ResultSetHeader>("DELETE FROM market_listings WHERE entry_group = ? AND source_kind = 'automated'", [group]);
    const src = marketSource(e.source)!;
    const base = {
      reraId: m.reraId, portal: src.name, sourceCode: src.code, group, url: e.url, kind: "automated" as const, confidence: "portal_claim", method: e.method,
      isPublic: src.automatedPublic, reraOnPage: m.method === "rera_on_page", matchMethod: m.method, matchScore: m.score, fetchedAt, observedOn: e.priceAsOf,
      enteredBy: null, priceBasis: e.priceBasis, notes: null,
    };
    await insertRow(conn, {
      ...base, config: null, carpetMin: e.carpetMinSqft, carpetMax: e.carpetMaxSqft, priceMin: e.priceMin, priceMax: e.priceMax, onRequest: e.priceOnRequest,
      possession: e.possession, evidence: e.evidence.slice(0, 20),
    });
    for (const c of mergeConfigs(e.configs)) {
      await insertRow(conn, {
        ...base, config: c.label, carpetMin: c.carpetMinSqft, carpetMax: c.carpetMaxSqft, priceMin: c.priceMin, priceMax: c.priceMax, onRequest: false,
        possession: null, evidence: null,
      });
    }
    return { rows: 1 + e.configs.length, replaced: del.affectedRows };
  });
}

/* ------------------------------------------------------------------------------------------------ */
/* Admin                                                                                             */
/* ------------------------------------------------------------------------------------------------ */

export type PickedProject = { id: number; slug: string; name: string; reraId: string; developer: string | null; area: string | null };

/** Project picker: RERA number, #id, slug or name (prefix/contains), 15 results. */
export async function searchProjects(q: string): Promise<PickedProject[]> {
  const s = q.trim();
  if (s.length < 2) return [];
  const sel = `SELECT p.id, p.slug, p.name, MIN(r.rera_id) rera_id, d.legal_name developer, COALESCE(t.name, di.name) area
     FROM projects p JOIN rera_registrations r ON r.project_id = p.id LEFT JOIN developers d ON d.id = p.developer_id
     LEFT JOIN geo_areas t ON t.id = p.taluka_id LEFT JOIN geo_areas di ON di.id = p.district_id`;
  let rows: Array<{ id: number; slug: string; name: string; rera_id: string; developer: string | null; area: string | null }>;
  if (/^#\d+$/.test(s)) rows = await query(`${sel} WHERE p.id = ? GROUP BY p.id`, [Number(s.slice(1))]);
  else if (/^P[RMCP]?\d{8,13}$/i.test(s)) rows = await query(`${sel} WHERE p.id IN (SELECT project_id FROM rera_registrations WHERE rera_id LIKE ?) GROUP BY p.id LIMIT 15`, [`${s.toUpperCase()}%`]);
  else rows = await query(`${sel} WHERE p.name LIKE ? OR p.slug = ? GROUP BY p.id ORDER BY (p.name LIKE ?) DESC, p.name LIMIT 15`, [`%${s}%`, s, `${s}%`]);
  return rows.map((r) => ({ id: Number(r.id), slug: r.slug, name: r.name, reraId: r.rera_id, developer: r.developer, area: r.area }));
}

export async function getPickedProject(id: number): Promise<PickedProject | null> {
  const [r] = await searchProjects(`#${id}`);
  return r ?? null;
}

export type AdminEntry = {
  group: string; projectId: number; projectName: string; projectSlug: string; reraId: string; sourceCode: string | null; sourceName: string; url: string | null;
  kind: string; confidence: string | null; isPublic: boolean; day: string; fetched: string; priceMin: number | null; priceMax: number | null; onRequest: boolean;
  priceBasis: string; possession: string | null; configs: Array<{ label: string; carpetMin: number | null; carpetMax: number | null; priceMin: number | null; priceMax: number | null }>;
  notes: string | null; enteredBy: string | null; reraOnPage: boolean; matchMethod: string | null;
};

function groupEntries(rows: Array<ListingRow & { project_id: number; project_name: string; project_slug: string; rera_id: string }>): AdminEntry[] {
  const by = new Map<string, AdminEntry>();
  for (const r of rows) {
    const g = r.entry_group ?? `row:${r.id}`;
    let e = by.get(g);
    if (!e) {
      e = {
        group: g, projectId: Number(r.project_id), projectName: r.project_name, projectSlug: r.project_slug, reraId: r.rera_id, sourceCode: r.source_code,
        sourceName: sourceName(r), url: r.listing_url, kind: r.source_kind, confidence: r.confidence, isPublic: !!r.display_public, day: r.day, fetched: r.fetched,
        priceMin: null, priceMax: null, onRequest: false, priceBasis: "unknown", possession: null, configs: [], notes: null, enteredBy: r.entered_by_email,
        reraOnPage: !!r.rera_verified_on_page, matchMethod: r.match_method,
      };
      by.set(g, e);
    }
    if (r.config_label) {
      e.configs.push({ label: r.config_label, carpetMin: n(r.carpet_sqft_min ?? r.carpet_sqft_claimed), carpetMax: n(r.carpet_sqft_max), priceMin: n(r.price_min), priceMax: n(r.price_max) });
    } else {
      Object.assign(e, { priceMin: n(r.price_min), priceMax: n(r.price_max), onRequest: !!r.price_on_request, priceBasis: r.price_basis, possession: r.possession_claimed, notes: r.notes });
    }
  }
  return [...by.values()];
}

const ADMIN_SELECT = `SELECT ${LISTING_COLS}, r.project_id, p.name project_name, p.slug project_slug, l.rera_id
  FROM market_listings l JOIN rera_registrations r ON r.rera_id = l.rera_id JOIN projects p ON p.id = r.project_id LEFT JOIN users u ON u.id = l.entered_by`;

/** All market rows of one project (including automated portal rows and internal-only entries) for staff. */
export async function projectEntries(projectId: number): Promise<AdminEntry[]> {
  const rows = await query<ListingRow & { project_id: number; project_name: string; project_slug: string; rera_id: string }>(
    `${ADMIN_SELECT} WHERE r.project_id = ? ORDER BY l.fetched_at DESC, l.id`,
    [projectId],
  );
  return groupEntries(rows);
}

/** Optional table filters (Admin → Market filter bar). Absent = previous behaviour (latest entries). */
export type EntryFilter = {
  q?: string; source?: string | null; confidence?: string | null; from?: string | null; to?: string | null; page?: number; dir?: "asc" | "desc";
};
export const ENTRY_CONFIDENCES = ["verified", "developer_claim", "manual_cited", "portal_claim", "licensed_feed"] as const;

export async function recentEntries(kind: "manual" | "automated", limit = 25, f: EntryFilter = {}): Promise<AdminEntry[]> {
  const where = ["m.source_kind = ?"];
  const params: unknown[] = [kind];
  let join = "";
  const q = (f.q ?? "").trim();
  if (q) {
    join = " LEFT JOIN rera_registrations rr ON rr.rera_id = m.rera_id LEFT JOIN projects pp ON pp.id = rr.project_id";
    const like = `%${likeEscape(q)}%`;
    where.push("(pp.name LIKE ? OR m.rera_id LIKE ? OR m.source_code LIKE ? OR m.portal LIKE ? OR m.listing_url LIKE ?)");
    params.push(like, like, like, like, like);
  }
  if (f.source) {
    where.push("COALESCE(m.source_code, m.portal) = ?");
    params.push(f.source);
  }
  if (f.confidence) {
    where.push("m.confidence = ?");
    params.push(f.confidence);
  }
  if (f.from) {
    where.push("m.fetched_at >= ?");
    params.push(`${f.from} 00:00:00`);
  }
  if (f.to) {
    where.push("m.fetched_at < DATE_ADD(?, INTERVAL 1 DAY)");
    params.push(f.to);
  }
  const page = Math.max(1, f.page ?? 1);
  const groups = await query<{ g: string }>(
    `SELECT COALESCE(m.entry_group, CONCAT('row:', m.id)) g, MAX(m.fetched_at) f FROM market_listings m${join} WHERE ${where.join(" AND ")}
      GROUP BY g ORDER BY f ${f.dir === "asc" ? "ASC" : "DESC"} LIMIT ? OFFSET ?`,
    [...params, limit, (page - 1) * limit],
  );
  if (!groups.length) return [];
  const named = groups.map((g) => g.g).filter((g) => !g.startsWith("row:"));
  const ids = groups.map((g) => g.g).filter((g) => g.startsWith("row:")).map((g) => Number(g.slice(4)));
  const rows = await query<ListingRow & { project_id: number; project_name: string; project_slug: string; rera_id: string }>(
    `${ADMIN_SELECT} WHERE ${[named.length ? `l.entry_group IN (${named.map(() => "?").join(",")})` : "", ids.length ? `l.id IN (${ids.map(() => "?").join(",")})` : ""].filter(Boolean).join(" OR ")}
      ORDER BY l.fetched_at DESC, l.id`,
    [...named, ...ids],
  );
  return groupEntries(rows);
}

export type MarketStats = {
  publicPriced: number;
  byBasis: Record<string, number>;
  manualEntries: number;
  manualProjects: number;
  autoPages: number;
  autoProjects: number;
  autoPriced: number;
  autoWithConfigs: number;
  bySource: Array<{ source: string; kind: string; pages: number; projects: number; priced: number; configs: number }>;
  lastRuns: Array<{ at: string; source: string; summary: string }>;
};

export async function marketStats(): Promise<MarketStats> {
  const [pp, man, auto, bySrc, runs] = await Promise.all([
    query<{ basis: string; c: number }>("SELECT basis, COUNT(*) c FROM project_public_price GROUP BY basis"),
    query<{ e: number; p: number }>(
      "SELECT COUNT(DISTINCT l.entry_group) e, COUNT(DISTINCT r.project_id) p FROM market_listings l JOIN rera_registrations r ON r.rera_id = l.rera_id WHERE l.source_kind = 'manual' AND l.entry_group LIKE 'manual:%'",
    ),
    query<{ g: number; p: number; priced: number; cfg: number }>(
      `SELECT COUNT(DISTINCT l.entry_group) g, COUNT(DISTINCT r.project_id) p,
              COUNT(DISTINCT IF(l.config_label IS NULL AND l.price_min IS NOT NULL, r.project_id, NULL)) priced,
              COUNT(DISTINCT IF(l.config_label IS NOT NULL, r.project_id, NULL)) cfg
         FROM market_listings l JOIN rera_registrations r ON r.rera_id = l.rera_id WHERE l.source_kind = 'automated'`,
    ),
    query<{ source: string; kind: string; pages: number; projects: number; priced: number; cfg: number }>(
      `SELECT COALESCE(l.source_code, l.portal) source, l.source_kind kind, COUNT(DISTINCT COALESCE(l.entry_group, l.id)) pages, COUNT(DISTINCT r.project_id) projects,
              COUNT(DISTINCT IF(l.config_label IS NULL AND l.price_min IS NOT NULL, r.project_id, NULL)) priced,
              COUNT(DISTINCT IF(l.config_label IS NOT NULL AND (l.carpet_sqft_min IS NOT NULL OR l.carpet_sqft_claimed IS NOT NULL), r.project_id, NULL)) cfg
         FROM market_listings l JOIN rera_registrations r ON r.rera_id = l.rera_id GROUP BY source, kind ORDER BY projects DESC`,
    ),
    query<{ at: string; diff_json: string | null }>(
      "SELECT DATE_FORMAT(created_at, '%Y-%m-%d %H:%i') at, diff_json FROM audit_log WHERE action = 'market.collect_run' ORDER BY id DESC LIMIT 8",
    ),
  ]);
  const byBasis: Record<string, number> = {};
  pp.forEach((r) => (byBasis[r.basis] = Number(r.c)));
  return {
    publicPriced: pp.reduce((a, r) => a + Number(r.c), 0), byBasis,
    manualEntries: Number(man[0]?.e ?? 0), manualProjects: Number(man[0]?.p ?? 0),
    autoPages: Number(auto[0]?.g ?? 0), autoProjects: Number(auto[0]?.p ?? 0), autoPriced: Number(auto[0]?.priced ?? 0), autoWithConfigs: Number(auto[0]?.cfg ?? 0),
    bySource: bySrc.map((r) => ({ source: r.source, kind: r.kind, pages: Number(r.pages), projects: Number(r.projects), priced: Number(r.priced), configs: Number(r.cfg) })),
    lastRuns: runs.map((r) => {
      let summary = "";
      try {
        const j = JSON.parse(r.diff_json ?? "{}") as Record<string, unknown>;
        summary = `${j.source}: ${j.pages} page(s), ${j.fetched} fetched, ${j.fromCache} cached, ${j.matched} matched, ${j.stored} stored`;
        return { at: r.at, source: String(j.source ?? ""), summary };
      } catch {
        return { at: r.at, source: "", summary };
      }
    }),
  };
}

export async function sourceAccess(): Promise<Map<string, { access: string; checked: string | null }>> {
  const rows = await query<{ code: string; access: string; checked: string | null }>(
    "SELECT code, access, DATE_FORMAT(last_checked_at, '%Y-%m-%d') checked FROM source_registry WHERE code LIKE 'portal\\_%' OR code IN ('developer_site','maharera_portal')",
  );
  return new Map(rows.map((r) => [r.code, { access: r.access, checked: r.checked }]));
}
