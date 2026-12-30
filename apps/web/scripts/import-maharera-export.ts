/**
 * Import the owner-supplied MahaRERA export into the database.
 *
 *   npm run import:maharera-export -- [folder]             dry run: counts and samples, nothing is changed
 *   npm run import:maharera-export -- [folder] --publish   apply
 *   options: --only=registrations,details,locations        run some of the steps
 *            --sample=2000                                 every n-th file only, about that many (quick dry run)
 *   (folder defaults to ../../projects/extracted_data; DATABASE_URL / DATABASE_SSL pick the database)
 *
 * Steps (all attributed to the `maharera_export` source, migration 003). Safe to re-run: unchanged values are skipped.
 *  1. Registrations — project_links.csv through the regular registry importer (lib/importer/run.ts).
 *  2. Details — details/<rera_id>.json.gz, mapped by lib/importer/maharera-details.ts:
 *     - fields → rera_project_details, decided value by value with lib/pipeline/provenance.decideWrite (a missing value never
 *       erases one, admin edits and verified values are kept, conflicts are logged, replaced values go to record_history,
 *       every value gets field_provenance). Written in batches, so it also runs in minutes against a remote database.
 *     - buildings, parking, professionals, agents, encumbrances, non-compliance → their tables, as one set per
 *       registration. A set that came from somewhere else (a person's capture, an admin edit) is left alone.
 *     - complaints, appeals and declared court cases → litigation, 'pending' review. No party names.
 *     - site address → projects.address when it is empty.
 *  3. Locations — the promoter's geotag for projects that have NO location yet. Skipped when it is 0,0, imprecise,
 *     outside MMR, a placeholder (same point used in several PIN codes or by 5+ promoters) or far from the project's PIN
 *     code. Score ≥ AUTO_MIN (0.70, owner decision 2026-11-17) is applied as "geocoded" (shown as "Location indicative");
 *     the rest wait in Admin → Location review. Existing locations are never moved.
 * The MahaRERA portal itself is never contacted.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { gunzip } from "node:zlib";
import type pg from "pg";
import { pool } from "../src/lib/db";
import { publishImport, stageImport } from "../src/lib/importer/run";
import {
  centres, mapDetail, scoreGeotag, type Geotag, type MappedDetail, type SectionTable,
} from "../src/lib/importer/maharera-details";
import { confidenceClass, decideWrite, normalizeValue, type CurrentValue } from "../src/lib/pipeline/provenance";
import { ADMIN_EDIT_SOURCE_TYPE } from "../src/lib/dd/merge-pure";
import { isAreaPin, needsPinSql } from "../src/lib/area-pin";

const SOURCE = "maharera_export";
const SOURCE_REF = { code: SOURCE, kind: "registry" };
const SOURCE_NAME = "MahaRERA public project data (owner-supplied export)";
const CONFIDENCE = 0.9;
const AUTO_MIN = 0.7;
const PLACEHOLDER_PROMOTERS = 5;
const BATCH = 400;
const gunzipAsync = promisify(gunzip);

const args = process.argv.slice(2);
const publish = args.includes("--publish");
const only = args.find((a) => a.startsWith("--only="))?.slice(7).split(",") ?? ["registrations", "details", "locations"];
const sample = Number(args.find((a) => a.startsWith("--sample="))?.slice(9) ?? 0);
const folder = path.resolve(args.find((a) => !a.startsWith("--")) ?? path.join(__dirname, "..", "..", "..", "projects", "extracted_data"));

const db = () => pool().pg;
const clip = (v: unknown, n: number) => (v == null ? null : String(v).slice(0, n));
const inc = (m: Record<string, number>, k: string, n = 1) => (m[k] = (m[k] ?? 0) + n);

async function tx<T>(fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await db().connect();
  try {
    await c.query("BEGIN");
    const r = await fn(c);
    await c.query("COMMIT");
    return r;
  } catch (e) {
    await c.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}
/** INSERT many rows through one JSON parameter. Returns the RETURNING rows. */
async function insertRows(c: pg.PoolClient, table: string, cols: string[], rows: Record<string, unknown>[], tail = "") {
  if (!rows.length) return [];
  const list = cols.map((x) => `"${x}"`).join(", ");
  return (await c.query(`INSERT INTO ${table} (${list}) SELECT ${list} FROM jsonb_populate_recordset(NULL::${table}, $1::jsonb) ${tail}`, [JSON.stringify(rows)])).rows;
}

/* ------------------------------------------------------------------ 1) registrations */
async function registrations() {
  const { importId, stats } = await stageImport(readFileSync(path.join(folder, "project_links.csv")), "project_links.csv", null, SOURCE);
  console.log(`\n[1] registrations: staged import #${importId}`);
  console.log(JSON.stringify({ asOf: stats.asOf, totalRows: stats.totalRows, inScope: stats.inScope, invalidRows: stats.invalidRows,
    newRegistrations: stats.newRegistrations, changedRegistrations: stats.changedRegistrations, unchanged: stats.unchangedRegistrations,
    changesByField: stats.changesByField, unmappedTalukas: stats.unmappedTalukas }));
  if (publish) console.log("published:", JSON.stringify(await publishImport(importId, null)));
  else await db().query("UPDATE imports SET status = 'failed' WHERE id = $1 AND status = 'dry_run'", [importId]);
}

/* ------------------------------------------------------------------ read the files */
async function readDetails(known: Set<string>): Promise<MappedDetail[]> {
  const dir = path.join(folder, "details");
  if (!existsSync(dir)) throw new Error(`No details folder in ${folder}`);
  const files = (await readdir(dir)).filter((f) => f.endsWith(".json.gz"));
  let wanted = files.filter((f) => known.has(f.slice(0, -8)));
  if (sample > 0 && sample < wanted.length) {
    const step = Math.floor(wanted.length / sample);
    wanted = wanted.filter((_, i) => i % step === 0);
  }
  const out: MappedDetail[] = [];
  let bad = 0, next = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (next < wanted.length) {
      const f = wanted[next++];
      try {
        const m = mapDetail(JSON.parse((await gunzipAsync(await readFile(path.join(dir, f)))).toString("utf8")));
        if (m && m.reraId === f.slice(0, -8)) out.push(m);
        else bad++;
      } catch {
        bad++;
      }
    }
  }));
  out.sort((a, b) => a.reraId.localeCompare(b.reraId));
  console.log(`\nfiles: ${files.length} in details/, ${wanted.length} for registrations in the database, ${bad} unreadable`);
  return out;
}

/* ------------------------------------------------------------------ 2) details */
const SECTION_COLS: Record<SectionTable, string[]> = {
  rera_buildings: ["rera_id", "building_name", "wing", "sanctioned_floors", "habitable_floors", "residential_units", "non_residential_units", "total_units"],
  rera_parking: ["rera_id", "building_name", "parking_type", "two_wheeler", "four_wheeler", "total", "allotted"],
  rera_professionals: ["rera_id", "role", "name", "registration_no"],
  rera_agents: ["rera_id", "agent_name", "agent_rera_no", "professional_type"],
  rera_encumbrances: ["rera_id", "asset_details", "lender", "charge_holder", "secured_amount", "secured_amount_raw", "available_in_cersai"],
  rera_non_compliance: ["rera_id", "complaint_no", "applied_on"],
};
const SECTIONS = Object.keys(SECTION_COLS) as SectionTable[];
const PROV_COLS = ["entity_type", "entity_id", "field_name", "value_json", "source_id", "source_name", "source_ref", "retrieved_at", "confidence", "confidence_score", "extraction_method", "is_current"];
const DATE_FIELDS = new Set(["original_completion", "revised_completion"]);

async function details(all: MappedDetail[], sourceId: number) {
  const fields = Object.keys(all[0].details);
  const actions: Record<string, number> = {}, filled: Record<string, number> = {}, sect: Record<string, number> = {};
  let refused = 0, addresses = 0, cases = 0;

  for (let i = 0; i < all.length; i += BATCH) {
    const part = all.slice(i, i + BATCH);
    const ids = part.map((m) => m.reraId);
    await tx(async (c) => {
      const cur = new Map<string, CurrentValue>();
      const stored = new Map<string, Record<string, unknown>>();
      for (const r of (await c.query("SELECT * FROM rera_project_details WHERE rera_id = ANY($1) FOR UPDATE", [ids])).rows) {
        stored.set(r.rera_id, r);
        // A value without provenance: same standing as in pipeline/provenance.baselineValue.
        for (const f of fields) if (r[f] != null) cur.set(`${r.rera_id}|${f}`, { value: r[f], source: { code: "unknown", kind: "other" }, confidenceScore: 0.6, confidenceClass: "indicative", provenanceId: null });
      }
      for (const r of (await c.query(
        `SELECT fp.id, fp.entity_id, fp.field_name, fp.value_json, fp.confidence, fp.confidence_score, fp.source_type, s.code, s.kind
           FROM field_provenance fp JOIN sources s ON s.id = fp.source_id
          WHERE fp.entity_type = 'rera_project_details' AND fp.entity_id = ANY($1) AND fp.is_current = 1 ORDER BY fp.id`, [ids])).rows) {
        cur.set(`${r.entity_id}|${r.field_name}`, {
          value: r.value_json == null ? null : JSON.parse(r.value_json), source: { code: r.code, kind: r.kind },
          confidenceScore: r.confidence_score == null ? null : Number(r.confidence_score), confidenceClass: r.confidence, provenanceId: Number(r.id),
          adminEdit: r.source_type === ADMIN_EDIT_SOURCE_TYPE,
        });
      }

      const prov: Record<string, unknown>[] = [], hist: Record<string, unknown>[] = [], conf: Record<string, unknown>[] = [], rows: Record<string, unknown>[] = [];
      const provRow = (m: MappedDetail, entity: string, field: string, value: unknown, applied: boolean) => ({
        entity_type: entity, entity_id: m.reraId, field_name: field, value_json: JSON.stringify(value), source_id: sourceId, source_name: SOURCE_NAME, source_ref: m.sourceUrl,
        retrieved_at: m.fetchedAt ?? new Date().toISOString().slice(0, 19).replace("T", " "), confidence: confidenceClass(CONFIDENCE), confidence_score: CONFIDENCE, extraction_method: "import", is_current: applied ? 1 : 0,
      });

      for (const m of part) {
        const set: Record<string, unknown> = {};
        const old = stored.get(m.reraId) ?? {};
        for (const f of fields) {
          const value = m.details[f];
          if (value != null) inc(filled, f);
          const current = cur.get(`${m.reraId}|${f}`) ?? null;
          const d = decideWrite(f, "rera_project_details", current, { value, source: SOURCE_REF, confidence: CONFIDENCE });
          inc(actions, d.action);
          if (d.action === "unchanged" || d.action === "skip_null") continue;
          const applied = d.action === "insert" || d.action === "overwrite";
          if (applied && DATE_FIELDS.has(f)) {
            // Table rule: a revised completion is never before the original one.
            const o = String((f === "original_completion" ? value : set.original_completion ?? old.original_completion) ?? "").slice(0, 10);
            const r = String((f === "revised_completion" ? value : old.revised_completion) ?? "").slice(0, 10);
            const later = f === "original_completion" && m.details.revised_completion != null;
            if (o && r && r < o && !later) { refused++; continue; }
          }
          prov.push(provRow(m, "rera_project_details", f, value, applied));
          if (applied) {
            set[f] = value;
            if (current && normalizeValue(current.value) !== null) hist.push({ entity: "rera_project_details", entity_id: m.reraId, field: f, old_value: clip(current.value, 2000), new_value: clip(value, 2000), source: SOURCE });
          } else {
            const wins = d.action === "maharera_wins";
            conf.push({ entity: "rera_project_details", entity_id: m.reraId, field: f, value_a: clip(current!.value, 1000), source_a: current!.source.code, value_b: clip(value, 1000), source_b: SOURCE, resolution: wins ? "maharera_wins" : null });
          }
        }
        if (Object.keys(set).length || !stored.has(m.reraId)) rows.push({ rera_id: m.reraId, ...set });
      }

      const cols = ["rera_id", ...fields];
      await insertRows(c, "rera_project_details", cols, rows,
        `ON CONFLICT (rera_id) DO UPDATE SET ${fields.map((f) => `"${f}" = COALESCE(EXCLUDED."${f}", rera_project_details."${f}")`).join(", ")}, updated_at = utc_timestamp()`);

      /* row sets */
      for (const table of SECTIONS) {
        const mark = new Map<string, string>(), foreign = new Set<string>(), has = new Set<string>();
        for (const r of (await c.query(`SELECT DISTINCT rera_id FROM ${table} WHERE rera_id = ANY($1)`, [ids])).rows) has.add(r.rera_id);
        for (const r of (await c.query(
          `SELECT entity_id, field_name, value_json, source_id FROM field_provenance
            WHERE entity_type = $1 AND is_current = 1 AND split_part(entity_id, ':', 1) = ANY($2) AND (entity_id = ANY($2) OR entity_id LIKE 'P%:%')`, [table, ids])).rows) {
          const id = String(r.entity_id).split(":")[0];
          if (r.field_name === "rows" && Number(r.source_id) === sourceId) mark.set(id, JSON.parse(r.value_json)?.sha ?? "");
          else foreign.add(id);
        }
        const replace: string[] = [], insert: Record<string, unknown>[] = [];
        for (const m of part) {
          const set = m.sections[table];
          if (!set.length) continue;
          const sha = createHash("sha256").update(JSON.stringify(set)).digest("hex").slice(0, 16);
          if (mark.get(m.reraId) === sha) { inc(sect, `${table} unchanged`); continue; }
          if (foreign.has(m.reraId) || (has.has(m.reraId) && !mark.has(m.reraId))) { inc(sect, `${table} kept (captured by the team)`); continue; }
          replace.push(m.reraId);
          for (const r of set) insert.push({ rera_id: m.reraId, ...r });
          prov.push(provRow(m, table, "rows", { rows: set.length, sha }, true));
        }
        if (replace.length) await c.query(`DELETE FROM ${table} WHERE rera_id = ANY($1)`, [replace]);
        await insertRows(c, table, SECTION_COLS[table], insert);
        inc(sect, `${table} registrations`, replace.length);
        inc(sect, `${table} rows`, insert.length);
      }

      /* complaints, appeals, declared cases */
      const haveCase = new Set((await c.query("SELECT forum, lower(case_no) k, rera_id FROM litigation WHERE rera_id = ANY($1)", [ids])).rows.map((r) => `${r.rera_id}|${r.forum}|${r.k}`));
      const lit = part.flatMap((m) => m.cases.filter((x) => !haveCase.has(`${m.reraId}|${x.forum}|${x.case_no.toLowerCase()}`)).map((x) => ({
        ...x, rera_id: m.reraId, match_method: "rera_no", match_confidence: 1, match_note: "Listed on the registration's own MahaRERA page", source_url: m.sourceUrl,
        source_code: SOURCE, fetched_at: m.fetchedAt, extraction_method: "import", entry_kind: "csv_import", review_status: "pending",
      })));
      await insertRows(c, "litigation", ["rera_id", "forum", "case_no", "case_type", "filing_date", "status", "summary", "match_method", "match_confidence", "match_note", "source_url", "source_code", "fetched_at", "extraction_method", "entry_kind", "review_status"], lit);
      cases += lit.length;

      /* provenance: insert, then retire what it replaces */
      const ins = await insertRows(c, "field_provenance", PROV_COLS, prov, "RETURNING id, is_current");
      const newIds = ins.filter((r) => Number(r.is_current) === 1).map((r) => Number(r.id));
      if (newIds.length) {
        await c.query(
          `UPDATE field_provenance o SET is_current = 0, superseded_by = n.id FROM field_provenance n
            WHERE n.id = ANY($1::bigint[]) AND o.entity_type = n.entity_type AND o.entity_id = n.entity_id AND o.field_name = n.field_name AND o.is_current = 1 AND o.id < n.id`, [newIds]);
      }
      await insertRows(c, "record_history", ["entity", "entity_id", "field", "old_value", "new_value", "source"], hist);
      await insertRows(c, "conflict_log", ["entity", "entity_id", "field", "value_a", "source_a", "value_b", "source_b", "resolution"], conf);

      /* project address, only where there is none */
      const addr = part.filter((m) => m.address).map((m) => ({ rera_id: m.reraId, address: m.address }));
      const up = await c.query(
        `UPDATE projects p SET address = a.address FROM (
           SELECT DISTINCT ON (r.project_id) r.project_id, x.address FROM jsonb_to_recordset($1::jsonb) AS x(rera_id text, address text)
             JOIN rera_registrations r ON r.rera_id = x.rera_id WHERE r.project_id IS NOT NULL ORDER BY r.project_id, r.rera_id) a
          WHERE p.id = a.project_id AND COALESCE(p.address, '') = '' RETURNING p.id, p.address`, [JSON.stringify(addr)]);
      addresses += up.rowCount ?? 0;
      await insertRows(c, "field_provenance", PROV_COLS, up.rows.map((r) => ({ ...provRow(part[0], "project", "address", r.address, true), entity_id: String(r.id), source_ref: null })));

      if (!publish) throw new DryRun();
    }).catch((e) => { if (!(e instanceof DryRun)) throw e; });
  }
  console.log(`\n[2] details: ${all.length} registrations`, JSON.stringify({ ...actions, refused_by_date_rule: refused }));
  console.log("    values present:", JSON.stringify(filled));
  console.log("    row sets:", JSON.stringify(sect));
  console.log(`    complaints / appeals / declared cases added for review: ${cases}; project addresses filled: ${addresses}`);
}
class DryRun extends Error {}

/* ------------------------------------------------------------------ 3) locations */
async function locations(all: MappedDetail[], sourceId: number) {
  const { rows: regs } = await db().query(
    `SELECT r.rera_id, r.promoter_name_raw promoter, p.id, p.pincode, p.taluka_id, p.location_status, p.location_accuracy_m, p.lat, p.lng
       FROM rera_registrations r JOIN projects p ON p.id = r.project_id`);
  const reg = new Map(regs.map((r) => [String(r.rera_id), r]));
  type P = { m: MappedDetail; geo: Geotag; r: (typeof regs)[number]; cell: string };
  const skip: Record<string, number> = {};
  const points: P[] = [];
  for (const m of all) {
    const r = reg.get(m.reraId);
    if (!r) continue;
    if (!m.geo) { inc(skip, "not filled in (0,0) or outside MMR"); continue; }
    if (m.geo.decimals < 4) { inc(skip, "imprecise"); continue; }
    points.push({ m, geo: m.geo, r, cell: `${m.geo.lat.toFixed(4)},${m.geo.lng.toFixed(4)}` });
  }
  const pins = new Map<string, Set<string>>(), proms = new Map<string, Set<string>>();
  for (const p of points) {
    (pins.get(p.cell) ?? pins.set(p.cell, new Set()).get(p.cell)!).add(String(p.r.pincode));
    (proms.get(p.cell) ?? proms.set(p.cell, new Set()).get(p.cell)!).add(String(p.r.promoter).toLowerCase());
  }
  const good = points.filter((p) => {
    const bad = pins.get(p.cell)!.size > 1 || proms.get(p.cell)!.size >= PLACEHOLDER_PROMOTERS;
    if (bad) inc(skip, "placeholder point shared by unrelated projects");
    return !bad;
  });
  // Middle of each PIN code / taluka: medians, so a few wrong geotags do not move them.
  const pinC = centres(good.map((p) => ({ ...p.geo, key: p.r.pincode })));
  const talC = centres(good.map((p) => ({ ...p.geo, key: p.r.taluka_id == null ? null : String(p.r.taluka_id) })));

  const best = new Map<number, { p: P; score: number; basis: string; distanceM: number | null }>();
  let agree = 0, disagree = 0;
  for (const p of good) {
    const s = scoreGeotag(p.geo, p.r.pincode ? pinC.get(p.r.pincode) : undefined, p.r.taluka_id == null ? undefined : talC.get(String(p.r.taluka_id)));
    if (!s) { inc(skip, "too far from the project's PIN code"); continue; }
    if (p.r.location_status !== "pending" && (p.r.location_status === "verified" || !isAreaPin(p.r.location_accuracy_m))) {
      const d = Math.hypot((Number(p.r.lat) - p.geo.lat) * 111_000, (Number(p.r.lng) - p.geo.lng) * 105_000);
      if (d <= 500) agree++; else disagree++;
      inc(skip, "already on the map");
      continue;
    }
    const prev = best.get(Number(p.r.id));
    if (!prev || s.score > prev.score) best.set(Number(p.r.id), { p, ...s });
  }
  const cands = [...best].map(([id, b]) => ({
    project_id: id, lat: Math.round(b.p.geo.lat * 1e6) / 1e6, lng: Math.round(b.p.geo.lng * 1e6) / 1e6, method: "maharera_geotag", score: b.score, source_id: sourceId, source_ref: `maharera:${b.p.m.reraId}`,
    evidence_json: JSON.stringify({ source: "MahaRERA promoter geotag (owner-supplied export)", reraId: b.p.m.reraId, link: b.p.m.sourceUrl, basis: b.basis, distanceM: b.distanceM, swapped: b.p.geo.swapped || undefined }),
  }));
  console.log(`\n[3] locations: ${cands.length} geotags for projects without a location`, JSON.stringify({ apply: cands.filter((c) => c.score >= AUTO_MIN).length, review: cands.filter((c) => c.score < AUTO_MIN).length }));
  console.log("    skipped:", JSON.stringify(skip), `| existing locations within 500 m of the geotag: ${agree}, further: ${disagree}`);
  if (!publish) return;

  await tx(async (c) => {
    const actor = (await c.query("SELECT id FROM users WHERE role = 'admin' AND is_active = 1 ORDER BY id LIMIT 1")).rows[0]?.id;
    if (!actor) throw new Error("No active admin user to record as the approver.");
    await insertRows(c, "location_candidates", ["project_id", "lat", "lng", "method", "score", "evidence_json", "source_id", "source_ref"], cands,
      `ON CONFLICT (project_id, source_ref) DO UPDATE SET lat = EXCLUDED.lat, lng = EXCLUDED.lng, score = EXCLUDED.score, evidence_json = EXCLUDED.evidence_json WHERE location_candidates.status = 'pending'`);
    // Applied when no other pending candidate points somewhere else (more than ~500 m away).
    const { rows: ok } = await c.query(
      `UPDATE location_candidates lc SET status = 'approved', reviewed_by = $1, reviewed_at = utc_timestamp()
         FROM projects p
        WHERE p.id = lc.project_id AND ${needsPinSql()} AND lc.status = 'pending' AND lc.method = 'maharera_geotag' AND lc.source_id = $2 AND lc.score >= $3
          AND lc.source_ref = ANY($4)
          AND NOT EXISTS (SELECT 1 FROM location_candidates o WHERE o.project_id = lc.project_id AND o.id <> lc.id AND o.status = 'pending'
                             AND sqrt(power((o.lat - lc.lat) * 111000, 2) + power((o.lng - lc.lng) * 105000, 2)) > 500)
        RETURNING lc.id, lc.project_id, lc.lat, lc.lng, lc.source_ref, lc.score`, [actor, sourceId, AUTO_MIN, cands.map((x) => x.source_ref)]);
    const pid = ok.map((r) => Number(r.project_id));
    const js = JSON.stringify(ok);
    const rec = "jsonb_to_recordset($1::jsonb) AS x(id bigint, project_id bigint, lat numeric, lng numeric, source_ref text, score numeric)";
    await c.query(`UPDATE projects p SET lat = x.lat, lng = x.lng, location_status = 'geocoded', location_source_id = $2, location_accuracy_m = 150 FROM ${rec} WHERE p.id = x.project_id`, [js, sourceId]);
    await c.query(`INSERT INTO project_locations (project_id, lng, lat) SELECT x.project_id, x.lng, x.lat FROM ${rec} ON CONFLICT (project_id) DO UPDATE SET lng = EXCLUDED.lng, lat = EXCLUDED.lat`, [js]);
    await c.query("UPDATE location_candidates SET status = 'superseded' WHERE status = 'pending' AND project_id = ANY($1::bigint[])", [pid]);
    await c.query("UPDATE field_provenance SET is_current = 0 WHERE entity_type = 'project' AND field_name = 'location' AND is_current = 1 AND entity_id = ANY($1)", [pid.map(String)]);
    await c.query(
      `INSERT INTO field_provenance (entity_type, entity_id, field_name, value_json, source_id, source_name, source_ref, retrieved_at, verified_by, confidence)
       SELECT 'project', x.project_id::text, 'location', jsonb_build_object('lat', x.lat, 'lng', x.lng)::text, $2, $3, x.source_ref, utc_timestamp(), $4, 'indicative' FROM ${rec}`, [js, sourceId, SOURCE_NAME, actor]);
    await c.query(
      `INSERT INTO audit_log (actor_id, action, entity_type, entity_id, diff_json)
       SELECT $2, 'location.approve_candidate', 'project', x.project_id::text, jsonb_build_object('candidateId', x.id, 'lat', x.lat, 'lng', x.lng, 'sourceRef', x.source_ref, 'score', x.score)::text FROM ${rec}`, [js, actor]);
    await c.query("INSERT INTO audit_log (actor_id, action, entity_type, entity_id, diff_json) VALUES ($1, 'location.auto_approve_run', 'location_candidates', NULL, $2)",
      [actor, JSON.stringify({ method: "maharera_geotag", min: AUTO_MIN, applied: ok.length, reason: "owner decision 2026-11-17: apply without manual review" })]);
    console.log(`applied ${ok.length}`);
  });
  const { rows: [left] } = await db().query("SELECT COUNT(*) FILTER (WHERE location_status <> 'pending') located, COUNT(*) total FROM projects");
  console.log(`projects with a location: ${left.located} of ${left.total}`);
}

/* ------------------------------------------------------------------ main */
async function main() {
  const t0 = Date.now();
  const lap = (s: string) => console.log(`    (${s}: ${((Date.now() - t0) / 1000).toFixed(0)}s)`);
  console.log(`MahaRERA export import from ${folder} — ${publish ? "PUBLISH" : "dry run"}`);
  if (only.includes("registrations")) { await registrations(); lap("registrations done"); }
  if (!only.includes("details") && !only.includes("locations")) return;
  const { rows: [src] } = await db().query("SELECT id FROM sources WHERE code = $1", [SOURCE]);
  if (!src) throw new Error("Source 'maharera_export' is missing; run npm run db:migrate.");
  const known = new Set((await db().query("SELECT rera_id FROM rera_registrations")).rows.map((r) => String(r.rera_id)));
  const all = await readDetails(known);
  lap("files read");
  if (!all.length) return;
  if (only.includes("details")) { await details(all, Number(src.id)); lap("details done"); }
  if (only.includes("locations")) { await locations(all, Number(src.id)); lap("locations done"); }
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.stack : e);
    process.exitCode = 1;
  })
  .finally(() => pool().end());
