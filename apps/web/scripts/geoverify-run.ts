/**
 * GEO VERIFY: multi-source pin verification → location_candidates (see docs/GEOVERIFY.md).
 *
 * Sources (observations), all cached locally so re-runs make no network requests:
 *   osm            named buildings/estates from the Geofabrik extract   (scripts/geoverify-osm-extract.ts)
 *   wikidata       building items (cache of scripts/pins-wikidata.ts)   (data/raw/wikidata/mmr-buildings.json)
 *   developer_site coordinates published on official developer pages   (scripts/geoverify-sites.ts)
 *   + every existing PENDING candidate of the project (any source), so agreeing candidates are merged
 *
 * Name matching reuses the shared matcher (src/lib/geo/osm-match.ts, docs/PINS.md); the cross-source score and
 * the taluka / pincode-area checks are in src/lib/geoverify/score.ts.
 *
 * Writes: one candidate per agreeing cluster (score ≥ 0.50). When several pending candidates of a project agree
 * within 250 m they are merged: the published one carries all evidence, the others become 'superseded'.
 * Disagreeing clusters stay pending side by side (capped at 0.65) for review. Projects whose location is
 * already verified or geocoded are never touched.
 *
 *   npx tsx --conditions=react-server --env-file=.env.local scripts/geoverify-run.ts
 *       [--status=active|completed|all] [--limit=N] [--offset=N] [--dry-run] [--verbose]
 *
 * Order: ongoing + ongoing_extended, then completed, then the rest; larger unit counts first.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import type { ResultSetHeader, RowDataPacket } from "../src/lib/pg-compat";
import { pool } from "../src/lib/db";
import { distanceM, indexFeatures, matchProject, nameKey, PostcodeGrid, type Candidate, type OsmFeature } from "../src/lib/geo/osm-match";
import { OSM_FEATURES_FILE, GEOVERIFY_DIR } from "../src/lib/geoverify/paths";
import { checkBoundary, guardNameMatch, PincodeIndex, verify, VERSION, type Observation, type SourceFamily, type Verified } from "../src/lib/geoverify/score";
import { loadMatchContext, sourceId, toMatchInput, type PendingProject } from "../src/lib/pins/context";
import { parseBuildings, type SparqlJson } from "../src/lib/pins/wikidata";
import { needsPinSql } from "../src/lib/area-pin";

const WIKIDATA_CACHE = path.resolve(process.cwd(), "..", "..", "data", "raw", "wikidata", "mmr-buildings.json");
const SITE_OBS_FILE = path.join(GEOVERIFY_DIR, "site-observations.json");
const MIN_WRITE = 0.5;

function arg(name: string): string | undefined {
  return process.argv.find((x) => x.startsWith(`--${name}=`))?.slice(name.length + 3);
}

type SiteObservation = { projectId: number; lat: number; lng: number; url: string; kind: string; score: number; excerpt: string; retrievedAt: string; reraIds: string[] };

const FAMILY_BY_SOURCE: Record<string, SourceFamily> = { osm: "osm", nominatim: "osm", wikidata: "wikidata", developer_site: "developer_site" };

async function main() {
  const dryRun = process.argv.includes("--dry-run");
  const verbose = process.argv.includes("--verbose");
  const status = arg("status") ?? "all";
  const limit = Number(arg("limit") ?? 0);
  const offset = Number(arg("offset") ?? 0);

  if (!existsSync(OSM_FEATURES_FILE)) throw new Error("OSM feature index missing: run scripts/geoverify-osm-extract.ts first.");
  const osm = JSON.parse(readFileSync(OSM_FEATURES_FILE, "utf8")) as {
    extractFile: string; builtAt: string; features: OsmFeature[]; postcodePoints: Array<{ lat: number; lng: number; postcode: string }>;
    placeNames?: string[];
  };
  const placeKeys = new Set((osm.placeNames ?? []).map(nameKey).filter(Boolean));
  const osmIdx = indexFeatures(osm.features);
  const postcodeGrid = new PostcodeGrid([...osm.features, ...osm.postcodePoints]);
  const pincodes = new PincodeIndex([
    ...osm.postcodePoints,
    ...osm.features.filter((f) => f.postcode).map((f) => ({ lat: f.lat, lng: f.lng, postcode: f.postcode! })),
  ]);
  const osmRetrieved = new Date(statSync(path.join(GEOVERIFY_DIR, "extract", osm.extractFile)).mtime).toISOString();

  let wdIdx = new Map<string, OsmFeature[]>();
  let wdRetrieved: string | null = null;
  if (existsSync(WIKIDATA_CACHE)) {
    const c = JSON.parse(readFileSync(WIKIDATA_CACHE, "utf8")) as { retrievedAt: string; json: SparqlJson };
    wdIdx = indexFeatures(parseBuildings(c.json));
    wdRetrieved = c.retrievedAt;
  }
  const siteObs = new Map<number, SiteObservation[]>();
  if (existsSync(SITE_OBS_FILE)) {
    for (const o of JSON.parse(readFileSync(SITE_OBS_FILE, "utf8")) as SiteObservation[]) {
      const l = siteObs.get(o.projectId) ?? [];
      l.push(o);
      siteObs.set(o.projectId, l);
    }
  }

  const ctx = await loadMatchContext();
  const [meta] = await pool().query<RowDataPacket[]>(`SELECT id, total_units FROM projects p WHERE ${needsPinSql()}`);
  const units = new Map(meta.map((r) => [Number(r.id), Number(r.total_units ?? 0)]));
  const rank = (p: PendingProject) => (p.derivedStatus === "ongoing" || p.derivedStatus === "ongoing_extended" ? 0 : p.derivedStatus === "completed" ? 1 : 2);
  let projects = ctx.projects
    .filter((p) => (status === "active" ? rank(p) === 0 : status === "completed" ? rank(p) === 1 : true))
    .sort((a, b) => rank(a) - rank(b) || (units.get(b.id) ?? 0) - (units.get(a.id) ?? 0) || a.id - b.id);
  projects = projects.slice(offset, limit > 0 ? offset + limit : undefined);

  const srcIds: Record<SourceFamily, number> = {
    osm: await sourceId("osm"),
    wikidata: await sourceId("wikidata"),
    developer_site: await sourceId("developer_site"),
  };
  const [pend] = await pool().query<RowDataPacket[]>(
    `SELECT c.id, c.project_id, c.lat, c.lng, c.score, c.method, c.source_ref, s.code
       FROM location_candidates c JOIN sources s ON s.id = c.source_id JOIN projects p ON p.id = c.project_id
      WHERE c.status = 'pending' AND ${needsPinSql()}`,
  );
  const pendingBy = new Map<number, RowDataPacket[]>();
  for (const r of pend) {
    const l = pendingBy.get(Number(r.project_id)) ?? [];
    l.push(r);
    pendingBy.set(Number(r.project_id), l);
  }

  const st = {
    projectsConsidered: projects.length, withObservation: 0, written: 0, inserted: 0, updated: 0, merged: 0, competing: 0,
    localityDropped: 0, band: { "high>=0.85": 0, "medium0.70-0.84": 0, "low<0.70": 0 }, multiFamily: 0, skippedLow: 0,
    byStatus: {} as Record<string, { considered: number; publishable: number }>,
  };
  for (const p of projects) {
    const bs = (st.byStatus[p.derivedStatus] ??= { considered: 0, publishable: 0 });
    bs.considered++;
    const input = toMatchInput(p, ctx);
    const obs: Observation[] = [];
    const nameObs = (family: SourceFamily, method: string, c: Candidate): Observation => {
      const g = guardNameMatch(
        { score: c.score, projectKey: nameKey(p.name), featureKey: nameKey(c.evidence.osmName), weakName: c.evidence.weakName, postcodeMatch: c.evidence.postcodeMatch },
        placeKeys,
      );
      if (g.centroidOnly) st.localityDropped++;
      return { family, lat: c.lat, lng: c.lng, ref: c.sourceRef, method, score: g.score, centroidOnly: g.centroidOnly, evidence: { ...c.evidence, matcherScore: c.score, guard: g.reason } };
    };
    for (const c of matchProject(input, osmIdx, { postcodes: postcodeGrid })) obs.push(nameObs("osm", "osm_extract_name_match", c));
    for (const c of matchProject(input, wdIdx)) obs.push(nameObs("wikidata", "wikidata_name_match", c));
    const area = { district: input.districtPolygon, local: input.talukaPolygon ?? null, localKind: input.localAreaKind ?? null };
    for (const s of siteObs.get(p.id) ?? []) {
      // RERA-ID-matched official page: 0.70 only when its point is inside the registered taluka (or compact district)
      // and the pincode area is not contradicted; otherwise it stays at the extractor's 0.60.
      const b = checkBoundary(s.lat, s.lng, area, p.pincode, pincodes);
      const score = b.insideLocal === true && b.pincode.status !== "inconsistent" ? Math.max(s.score, 0.7) : s.score;
      obs.push({ family: "developer_site", lat: s.lat, lng: s.lng, ref: s.url, method: `site_${s.kind}`, score, evidence: { excerpt: s.excerpt, retrievedAt: s.retrievedAt, reraIds: s.reraIds } });
    }
    for (const r of pendingBy.get(p.id) ?? []) {
      const dup = obs.find((o) => o.ref === r.source_ref);
      if (dup) {
        dup.candidateId = Number(r.id);
        continue;
      }
      obs.push({
        family: FAMILY_BY_SOURCE[String(r.code)] ?? "osm", lat: Number(r.lat), lng: Number(r.lng), ref: String(r.source_ref ?? `candidate:${r.id}`),
        method: `existing_${r.code}_${r.method}`, score: Number(r.score), candidateId: Number(r.id),
      });
    }
    if (!obs.length) continue;
    st.withObservation++;
    const results = verify(obs, { area, pincode: p.pincode, pincodes });
    if (results.length > 1) st.competing++;
    for (const v of results) {
      if (v.score < MIN_WRITE) {
        st.skippedLow++;
        continue;
      }
      if (v.families.length >= 2) st.multiFamily++;
      st.band[v.score >= 0.85 ? "high>=0.85" : v.score >= 0.7 ? "medium0.70-0.84" : "low<0.70"]++;
      if (v.score >= 0.7 && results.length === 1) bs.publishable++;
      if (verbose) console.log(`${p.id} ${p.name} → ${v.lat},${v.lng} ${v.score} [${v.families.join("+")}] ${v.reasons.join("; ")}`);
      const res = await writeVerified(p, v, { srcIds, dryRun, osmRetrieved, osmExtract: osm.extractFile, wdRetrieved });
      st.written++;
      st.inserted += res.inserted;
      st.updated += res.updated;
      st.merged += res.merged;
    }
  }
  console.log("\n=== geoverify summary ===");
  console.log(JSON.stringify({ dryRun, status, ...st }, null, 2));
}

async function writeVerified(
  p: PendingProject,
  v: Verified,
  o: { srcIds: Record<SourceFamily, number>; dryRun: boolean; osmRetrieved: string; osmExtract: string; wdRetrieved: string | null },
): Promise<{ inserted: number; updated: number; merged: number }> {
  const primary = v.primary;
  const method = primary.family === "osm" ? "osm_name_match" : "geocoder";
  // A pre-existing candidate as the primary keeps its own source; otherwise the family's source.
  const evidence = {
    ...(primary.evidence ?? {}),
    ...(primary.family === "developer_site" ? { osmName: `Official site map: ${primary.ref}` } : {}),
    geoverify: {
      version: VERSION,
      score: v.score,
      reasons: v.reasons,
      families: v.families,
      clusters: v.clusters,
      boundary: v.boundary,
      members: v.members.map((m) => ({
        family: m.family, method: m.method, ref: m.ref, score: m.score, lat: m.lat, lng: m.lng,
        distanceM: Math.round(distanceM(v.lat, v.lng, m.lat, m.lng)), candidateId: m.candidateId ?? null,
      })),
      fetched: {
        osm: `${o.osmExtract} (Geofabrik, downloaded ${o.osmRetrieved})`,
        ...(v.families.includes("wikidata") ? { wikidata: o.wdRetrieved } : {}),
        ...(v.families.includes("developer_site") ? { developer_site: v.members.find((m) => m.family === "developer_site")?.evidence?.retrievedAt ?? null } : {}),
      },
      verifiedAt: new Date().toISOString(),
    },
  };
  const others = v.members.filter((m) => m.candidateId && m.ref !== primary.ref).map((m) => m.candidateId!);
  if (o.dryRun) return { inserted: 0, updated: 0, merged: others.length };

  const conn = await pool().getConnection();
  try {
    await conn.beginTransaction();
    let inserted = 0, updated = 0;
    if (primary.candidateId && primary.method.startsWith("existing_")) {
      // The primary is an existing row from another pipeline: refresh its score/evidence in place.
      await conn.query("UPDATE location_candidates SET score = ?, evidence_json = ? WHERE id = ? AND status = 'pending'", [
        v.score, JSON.stringify(evidence), primary.candidateId,
      ]);
      updated++;
    } else {
      const [res] = await conn.query<ResultSetHeader>(
        `INSERT INTO location_candidates (project_id, lat, lng, method, score, evidence_json, source_id, source_ref)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           lat = IF(status = 'pending', VALUES(lat), lat), lng = IF(status = 'pending', VALUES(lng), lng),
           score = IF(status = 'pending', VALUES(score), score), evidence_json = IF(status = 'pending', VALUES(evidence_json), evidence_json)`,
        [p.id, Math.round(v.lat * 1e6) / 1e6, Math.round(v.lng * 1e6) / 1e6, method, v.score, JSON.stringify(evidence), o.srcIds[primary.family], primary.ref.slice(0, 1000)],
      );
      if (res.affectedRows === 1) inserted++;
      else if (res.affectedRows === 2) updated++;
    }
    if (others.length) {
      await conn.query("UPDATE location_candidates SET status = 'superseded' WHERE id IN (?) AND status = 'pending'", [others]);
      await conn.query(
        "INSERT INTO audit_log (actor_id, action, entity_type, entity_id, diff_json) VALUES (NULL, 'location.geoverify_merge', 'project', ?, ?)",
        [String(p.id), JSON.stringify({ kept: primary.ref, superseded: others, withinM: 250, version: VERSION })],
      );
    }
    await conn.commit();
    return { inserted, updated, merged: others.length };
  } catch (e) {
    await conn.rollback().catch(() => {});
    throw e;
  } finally {
    conn.release();
  }
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => pool().end());
