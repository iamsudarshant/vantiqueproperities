/**
 * Import the owner-supplied MahaRERA export (data/project_details) into the database.
 *
 *   npm run import:maharera-export -- [folder]             dry run: counts and samples, nothing is changed
 *   npm run import:maharera-export -- [folder] --publish   apply
 *   (folder defaults to ../../data/project_details; DATABASE_URL / DATABASE_SSL pick the database)
 *
 * Steps (all attributed to the `maharera_export` source, migration 003):
 *  1. Registrations — project_links.csv through the regular registry importer (lib/importer/run.ts): status, dates,
 *     units and promoter of every MMR registration, new registrations become projects, changes go to
 *     project_changes / record_history, admin edits are re-applied, project fields recomputed.
 *  2. Details — project_details_summary.csv → rera_project_details through lib/pipeline/provenance.writeField:
 *     a missing value never erases one, admin edits and verified values are never overwritten, conflicts are logged,
 *     replaced values go to record_history, every value gets field_provenance.
 *  3. Locations — the promoter's geotag (project_links.csv latitude/longitude) becomes a location candidate
 *     (method maharera_geotag) for projects that still have NO location. A geotag is skipped when it is imprecise,
 *     outside MMR, or shared by registrations in different PIN codes (head-office coordinates). Score from the
 *     distance to the project's PIN-code centroid (located projects), else its taluka centroid. Candidates scoring
 *     ≥ AUTO_MIN (0.70, owner decision 2026-11-17) are applied when they are the project's only pending candidate,
 *     as "geocoded" (shown as "Location indicative"); the rest wait in Admin → Location review.
 * The MahaRERA portal itself is never contacted.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { parse } from "csv-parse/sync";
import type { RowDataPacket } from "../src/lib/pg-compat";
import { pool } from "../src/lib/db";
import { publishImport, stageImport } from "../src/lib/importer/run";
import { writeField, type WriteAction } from "../src/lib/pipeline/provenance";
import { writeCandidates, type PinCandidate } from "../src/lib/pins/write";
import { approveCandidate, assertInMmr } from "../src/lib/locations";
import { distanceM } from "../src/lib/geo/osm-match";

const SOURCE = "maharera_export";
const AUTO_MIN = 0.7;
const AS_OF_IST = "2026-12-24T00:00:00+05:30";

type Row = Record<string, string>;
const args = process.argv.slice(2);
const publish = args.includes("--publish");
const folder = path.resolve(args.find((a) => !a.startsWith("--")) ?? path.join(__dirname, "..", "..", "..", "data", "project_details"));

const readCsv = (file: string): Row[] =>
  parse(readFileSync(path.join(folder, file), "utf8"), { columns: true, bom: true, skip_empty_lines: true, relax_quotes: true }) as Row[];

/* ------------------------------------------------------------------ value helpers */
const txt = (v: unknown, max: number): string | null => {
  const s = String(v ?? "").replace(/\s+/g, " ").trim();
  return s && !/^(null|na|n\/a|-|0)$/i.test(s) ? s.slice(0, max) : null;
};
const num = (v: unknown): number | null => {
  const s = String(v ?? "").replace(/,/g, "").trim();
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
};
const pos = (v: unknown): number | null => {
  const n = num(v);
  return n != null && n > 0 ? n : null;
};
const isoDate = (v: unknown): string | null => (/^\d{4}-\d{2}-\d{2}$/.test(String(v ?? "").trim()) ? String(v).trim() : null);
type Obj = Record<string, unknown>;
const json = (v: unknown): unknown => {
  const s = String(v ?? "").trim();
  if (!s || !"[{".includes(s[0])) return null;
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
};
const count = (v: unknown): number | null => {
  const s = String(v ?? "").trim();
  if (s === "") return null;
  const n = Number(s);
  if (Number.isInteger(n) && n >= 0) return n;
  const j = json(s);
  return Array.isArray(j) ? j.length : null;
};
const decimals = (v: string) => (v.includes(".") ? v.split(".")[1].replace(/0+$/, "").length : 0);

/** rera_project_details values from one summary row (only fields the export states unambiguously). */
function detailValues(r: Row): Record<string, unknown> {
  const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
  const land = obj(json(r.land_header));
  const geo = obj(json(r.geo_tagging));
  const bankList = json(r.bank_details);
  const banks: Obj[] = Array.isArray(bankList) ? bankList.map(obj) : [];
  const bank = banks.find((b) => b.personType === "P") ?? banks[0] ?? {};
  const original = isoDate(r.original_completion_date);
  const proposed = isoDate(r.proposed_completion_date);
  const litig = count(r.litigations);
  const ext = count(r.extensions);
  const lat = num(geo.latitude), lng = num(geo.longitude);
  const geoOk = lat != null && lng != null && lat >= 18 && lat <= 20.5 && lng >= 72.5 && lng <= 74;
  const pin = String(r.pincode ?? "").trim();
  return {
    project_status_text: txt(r.current_status || r.project_status, 60),
    promoter_type_text: txt(r.promoter_type, 80),
    street: txt(r.street, 300),
    locality: txt(r.locality, 160),
    village: txt(r.village, 160),
    taluka: txt(r.taluka, 160),
    district: txt(r.district, 160),
    pincode: /^\d{6}$/.test(pin) ? pin : null,
    boundary_east: txt(r.boundary_east, 300),
    boundary_west: txt(r.boundary_west, 300),
    boundary_north: txt(r.boundary_north, 300),
    boundary_south: txt(r.boundary_south, 300),
    cts_survey_no: txt(land.finalPlotBearingNumber, 200),
    land_area_sqm: pos(land.landAreaSqmts),
    latitude: geoOk ? lat : null,
    longitude: geoOk ? lng : null,
    bank_name: txt(bank.bankFullName, 200),
    bank_ifsc: /^[A-Z]{4}0[A-Z0-9]{6}$/.test(String(bank.ifsccode ?? "").trim().toUpperCase()) ? String(bank.ifsccode).trim().toUpperCase() : null,
    original_completion: original,
    revised_completion: proposed && original && proposed > original ? proposed : null,
    extension_count: ext,
    litigation_declared: litig == null ? null : litig > 0 ? 1 : 0,
  };
}

/* ------------------------------------------------------------------ location scoring */
type Centroid = { lat: number; lng: number; n: number };
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};
async function centroids(column: "pincode" | "taluka_id"): Promise<Map<string, Centroid>> {
  const [rows] = await pool().query<RowDataPacket[]>(
    `SELECT ${column} AS k, lat, lng FROM projects WHERE location_status <> 'pending' AND ${column} IS NOT NULL`,
  );
  const by = new Map<string, { lat: number[]; lng: number[] }>();
  for (const r of rows) {
    const g = by.get(String(r.k)) ?? { lat: [], lng: [] };
    g.lat.push(Number(r.lat));
    g.lng.push(Number(r.lng));
    by.set(String(r.k), g);
  }
  const out = new Map<string, Centroid>();
  for (const [k, g] of by) out.set(k, { lat: median(g.lat), lng: median(g.lng), n: g.lat.length });
  return out;
}

function scoreGeotag(
  lat: number, lng: number, pin: Centroid | undefined, taluka: Centroid | undefined,
): { score: number; basis: string; distanceM: number | null } | null {
  if (pin && pin.n >= 3) {
    const d = distanceM(lat, lng, pin.lat, pin.lng);
    if (d <= 2000) return { score: 0.9, basis: "pincode", distanceM: Math.round(d) };
    if (d <= 4000) return { score: 0.78, basis: "pincode", distanceM: Math.round(d) };
    if (d <= 8000) return { score: 0.6, basis: "pincode", distanceM: Math.round(d) };
    return null;
  }
  if (taluka && taluka.n >= 5) {
    const d = distanceM(lat, lng, taluka.lat, taluka.lng);
    if (d <= 15000) return { score: 0.72, basis: "taluka", distanceM: Math.round(d) };
    if (d <= 30000) return { score: 0.55, basis: "taluka", distanceM: Math.round(d) };
    return null;
  }
  return { score: 0.55, basis: "none", distanceM: null };
}

/* ------------------------------------------------------------------ main */
async function main() {
  console.log(`MahaRERA export import from ${folder} — ${publish ? "PUBLISH" : "dry run"}`);
  const linksFile = path.join(folder, "project_links.csv");

  // 1) Registrations
  const { importId, stats } = await stageImport(readFileSync(linksFile), "project_links.csv", null, SOURCE);
  console.log(`\n[1] registrations: staged import #${importId}`);
  console.log(JSON.stringify({ asOf: stats.asOf, totalRows: stats.totalRows, inScope: stats.inScope, invalidRows: stats.invalidRows,
    newRegistrations: stats.newRegistrations, changedRegistrations: stats.changedRegistrations, unchanged: stats.unchangedRegistrations,
    changesByField: stats.changesByField, unmappedTalukas: stats.unmappedTalukas }, null, 1));
  if (publish) {
    const t = Date.now();
    console.log("published:", JSON.stringify(await publishImport(importId, null)), `${((Date.now() - t) / 1000).toFixed(0)}s`);
  } else {
    await pool().query("UPDATE imports SET status = 'failed' WHERE id = ? AND status = 'dry_run'", [importId]);
  }

  // 2) Details
  const summary = readCsv("project_details_summary.csv");
  const [regRows] = await pool().query<RowDataPacket[]>("SELECT rera_id FROM rera_registrations");
  const known = new Set(regRows.map((r) => String(r.rera_id)));
  const actions: Record<WriteAction | "rejected_by_db", number> = {
    insert: 0, overwrite: 0, unchanged: 0, skip_null: 0, maharera_wins: 0, keep_verified: 0, rejected_by_db: 0,
  };
  const rejectedSamples: string[] = [];
  let detailProjects = 0, detailUnknown = 0;
  for (const r of summary) {
    const reraId = String(r.rera_id ?? "").trim();
    if (!known.has(reraId)) {
      detailUnknown++;
      continue;
    }
    detailProjects++;
    const conn = await pool().getConnection();
    try {
      await conn.beginTransaction();
      for (const [field, value] of Object.entries(detailValues(r))) {
        // One savepoint per field: a value the table's checks refuse (e.g. a revised completion before an existing
        // original completion) is skipped and counted, the project's other fields still go in.
        await conn.query("SAVEPOINT vp_field");
        let res;
        try {
          res = await writeField(conn, {
          entityType: "rera_project_details", entityId: reraId, field, value, source: SOURCE,
          provenance: { source_name: "MahaRERA public project data (owner-supplied export, 24 Dec 2026)", source_url: r.project_link || "",
            fetched_at: AS_OF_IST, confidence: 0.9, extraction_method: "import" },
            target: { table: "rera_project_details", keyColumn: "rera_id", keyValue: reraId, column: field },
          });
          await conn.query("RELEASE SAVEPOINT vp_field");
        } catch (e) {
          await conn.query("ROLLBACK TO SAVEPOINT vp_field");
          actions.rejected_by_db++;
          if (rejectedSamples.length < 5) rejectedSamples.push(`${reraId}.${field}: ${e instanceof Error ? e.message.slice(0, 120) : e}`);
          continue;
        }
        actions[res.action]++;
      }
      if (publish) await conn.commit();
      else await conn.rollback();
    } catch (e) {
      await conn.rollback().catch(() => {});
      throw e;
    } finally {
      conn.release();
    }
  }
  console.log(`\n[2] details: ${detailProjects} projects (${detailUnknown} not registered in MMR scope)`, JSON.stringify(actions));
  for (const x of rejectedSamples) console.log(`    refused: ${x}`);

  // 3) Locations
  const links = readCsv("project_links.csv");
  const byKey = new Map<string, Set<string>>(); // rounded coordinate → pincodes using it
  for (const l of links) {
    const lat = num(l.latitude), lng = num(l.longitude);
    if (lat == null || lng == null) continue;
    const k = `${lat.toFixed(4)},${lng.toFixed(4)}`;
    (byKey.get(k) ?? byKey.set(k, new Set()).get(k)!).add(String(l.pincode ?? ""));
  }
  const [pending] = await pool().query<RowDataPacket[]>(
    `SELECT p.id, p.pincode, p.taluka_id, r.rera_id FROM projects p JOIN rera_registrations r ON r.project_id = p.id
      WHERE p.location_status = 'pending'`,
  );
  const projectOf = new Map<string, { id: number; pincode: string | null; taluka: string | null }>();
  for (const p of pending) projectOf.set(String(p.rera_id), { id: Number(p.id), pincode: p.pincode, taluka: p.taluka_id == null ? null : String(p.taluka_id) });
  const pinC = await centroids("pincode");
  const talC = await centroids("taluka_id");
  const skip: Record<string, number> = { no_geotag: 0, imprecise: 0, outside_mmr: 0, shared: 0, far_from_area: 0, not_pending: 0 };
  const best = new Map<number, PinCandidate>();
  for (const l of links) {
    const proj = projectOf.get(String(l.rera_id));
    if (!proj) {
      skip.not_pending++;
      continue;
    }
    const lat = num(l.latitude), lng = num(l.longitude);
    if (lat == null || lng == null) {
      skip.no_geotag++;
      continue;
    }
    if (decimals(String(l.latitude)) < 4 || decimals(String(l.longitude)) < 4) {
      skip.imprecise++;
      continue;
    }
    try {
      assertInMmr(lat, lng);
    } catch {
      skip.outside_mmr++;
      continue;
    }
    if ((byKey.get(`${lat.toFixed(4)},${lng.toFixed(4)}`)?.size ?? 0) > 1) {
      skip.shared++;
      continue;
    }
    const s = scoreGeotag(lat, lng, proj.pincode ? pinC.get(proj.pincode) : undefined, proj.taluka ? talC.get(proj.taluka) : undefined);
    if (!s) {
      skip.far_from_area++;
      continue;
    }
    const cand: PinCandidate = {
      projectId: proj.id, lat, lng, score: s.score, sourceRef: `maharera:${l.rera_id}`,
      evidence: { source: "MahaRERA promoter geotag (owner-supplied export, 24 Dec 2026)", reraId: l.rera_id, link: l.project_link || null,
        basis: s.basis, distanceM: s.distanceM },
    };
    const prev = best.get(proj.id);
    if (!prev || cand.score > prev.score) best.set(proj.id, cand); // one candidate per project (phases share a project)
  }
  const cands = [...best.values()];
  const band = (lo: number, hi: number) => cands.filter((c) => c.score >= lo && c.score < hi).length;
  console.log(`\n[3] locations: ${cands.length} candidates for projects without a location`,
    JSON.stringify({ auto_0_70_plus: band(AUTO_MIN, 2), review_below_0_70: band(0, AUTO_MIN), skipped: skip }));
  if (!publish) return;

  const [[src]] = await pool().query<RowDataPacket[]>("SELECT id FROM sources WHERE code = ?", [SOURCE]);
  console.log("candidates written:", JSON.stringify(await writeCandidates(cands, { method: "maharera_geotag", sourceId: Number(src.id) })));
  const [actors] = await pool().query<RowDataPacket[]>("SELECT id FROM users WHERE role = 'admin' AND is_active = 1 ORDER BY id LIMIT 1");
  if (!actors[0]) throw new Error("No active admin user to record as the approver.");
  const actor = Number(actors[0].id);
  const [elig] = await pool().query<RowDataPacket[]>(
    `SELECT c.id FROM location_candidates c JOIN projects p ON p.id = c.project_id
      WHERE c.status = 'pending' AND c.method = 'maharera_geotag' AND c.score >= ? AND p.location_status = 'pending'
        AND (SELECT COUNT(*) FROM location_candidates c2 WHERE c2.project_id = c.project_id AND c2.status = 'pending') = 1`,
    [AUTO_MIN],
  );
  let applied = 0, failed = 0;
  for (const c of elig) {
    try {
      await approveCandidate(Number(c.id), actor);
      applied++;
    } catch (e) {
      failed++;
      if (failed <= 5) console.warn(`  skip candidate #${c.id}: ${e instanceof Error ? e.message : e}`);
    }
  }
  await pool().query(
    "INSERT INTO audit_log (actor_id, action, entity_type, entity_id, diff_json) VALUES (?, 'location.auto_approve_run', 'location_candidates', NULL, ?)",
    [actor, JSON.stringify({ method: "maharera_geotag", min: AUTO_MIN, applied, failed, reason: "owner decision 2026-11-17: apply without manual review" })],
  );
  const [[left]] = await pool().query<RowDataPacket[]>(
    "SELECT SUM(CASE WHEN location_status <> 'pending' THEN 1 ELSE 0 END) located, COUNT(*) total FROM projects",
  );
  console.log(`applied ${applied}, failed ${failed}; projects with a location: ${left.located} of ${left.total}`);
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.stack : e);
    process.exitCode = 1;
  })
  .finally(() => pool().end());
