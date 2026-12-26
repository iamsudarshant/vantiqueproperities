/**
 * Accuracy spot-check of pins applied from geoverify candidates (read-only).
 *
 *   npx tsx --conditions=react-server --env-file=.env.local scripts/geoverify-spotcheck.ts [--n=20] [--seed=1]
 *       [--refs=<file.json>]
 *
 * Without --refs: prints a reproducible random sample of applied geoverify pins (project, registry pincode/taluka,
 * pin, evidence) for checking against a second source, and writes it to data/raw/geoverify/spotcheck-sample.json.
 * With --refs: a JSON array [{projectId, lat, lng, source}] of reference coordinates from a second, independent
 * source (e.g. the developer's own project page / brochure map) → error distance per pin and the distribution.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { RowDataPacket } from "../src/lib/pg-compat";
import { pool } from "../src/lib/db";
import { distanceM } from "../src/lib/geo/osm-match";
import { GEOVERIFY_DIR } from "../src/lib/geoverify/paths";

function arg(name: string): string | undefined {
  return process.argv.find((x) => x.startsWith(`--${name}=`))?.slice(name.length + 3);
}

function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

async function main() {
  const n = Number(arg("n") ?? 20);
  const seed = Number(arg("seed") ?? 1);
  const refsFile = arg("refs");
  const [rows] = await pool().query<RowDataPacket[]>(
    `SELECT c.id candidate_id, p.id project_id, p.name, p.pincode, p.derived_status, p.total_units, ta.name taluka, di.name district,
            p.lat, p.lng, c.source_ref, c.score,
            JSON_UNQUOTE(JSON_EXTRACT(c.evidence_json, '$.osmName')) osm_name,
            JSON_EXTRACT(c.evidence_json, '$.geoverify.families') families
       FROM location_candidates c JOIN projects p ON p.id = c.project_id
       LEFT JOIN geo_areas ta ON ta.id = p.taluka_id LEFT JOIN geo_areas di ON di.id = p.district_id
      WHERE c.status = 'approved' AND JSON_EXTRACT(c.evidence_json, '$.geoverify.version') IS NOT NULL
      ORDER BY c.id`,
  );
  if (!refsFile) {
    const r = rng(seed);
    const pool_ = [...rows];
    const sample: RowDataPacket[] = [];
    while (sample.length < n && pool_.length) sample.push(pool_.splice(Math.floor(r() * pool_.length), 1)[0]);
    const out = sample.map((s) => ({
      projectId: Number(s.project_id), name: s.name, pincode: s.pincode, taluka: s.taluka, district: s.district, status: s.derived_status,
      units: s.total_units, pin: [Number(s.lat), Number(s.lng)], osmName: s.osm_name, sourceRef: s.source_ref, score: Number(s.score),
      families: JSON.parse(String(s.families ?? "[]")),
    }));
    writeFileSync(path.join(GEOVERIFY_DIR, "spotcheck-sample.json"), JSON.stringify(out, null, 1));
    console.log(`${rows.length} applied geoverify pins; sample of ${out.length} (seed ${seed}):`);
    console.table(out.map((o) => ({ id: o.projectId, name: o.name.slice(0, 40), pin: o.pincode, taluka: o.taluka, lat: o.pin[0], lng: o.pin[1], osm: (o.osmName ?? "").slice(0, 30), score: o.score })));
    return;
  }
  if (!existsSync(refsFile)) throw new Error(`No such file: ${refsFile}`);
  const refs = JSON.parse(readFileSync(refsFile, "utf8")) as Array<{ projectId: number; lat: number; lng: number; source: string }>;
  const byId = new Map(rows.map((r) => [Number(r.project_id), r]));
  const res = refs.flatMap((ref) => {
    const p = byId.get(ref.projectId);
    if (!p) return [];
    return [{ id: ref.projectId, name: String(p.name).slice(0, 40), errorM: Math.round(distanceM(Number(p.lat), Number(p.lng), ref.lat, ref.lng)), source: ref.source.slice(0, 60) }];
  });
  console.table(res);
  const d = res.map((r) => r.errorM).sort((a, b) => a - b);
  const q = (x: number) => d[Math.min(d.length - 1, Math.floor(x * d.length))];
  console.log(JSON.stringify({ checked: d.length, medianM: q(0.5), p90M: q(0.9), maxM: d[d.length - 1], within100m: d.filter((x) => x <= 100).length, within250m: d.filter((x) => x <= 250).length, over500m: d.filter((x) => x > 500).length }));
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => pool().end());
