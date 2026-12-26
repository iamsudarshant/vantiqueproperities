/**
 * Build the MMR feature index from a Geofabrik OSM extract (ODbL) — no Overpass, no Nominatim.
 *
 *   npx tsx scripts/geoverify-osm-extract.ts [--download] [--file=<path.osm.pbf>]
 *
 * --download fetches https://download.geofabrik.de/asia/india/western-zone-latest.osm.pbf (≈ 220 MB, one request;
 * Geofabrik serves these extracts for exactly this purpose) and verifies its published MD5.
 * Output: data/raw/geoverify/osm-mmr-features.json (features + postcode points + provenance), read by
 * scripts/geoverify-run.ts. Re-run after downloading a newer extract.
 */
import { createHash } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, readdirSync, writeFileSync, statSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { extractMmrFeatures, MMR_BBOX } from "../src/lib/geoverify/osm-extract";
import { GEOVERIFY_DIR, OSM_FEATURES_FILE, USER_AGENT } from "../src/lib/geoverify/paths";

const EXTRACT_DIR = path.join(GEOVERIFY_DIR, "extract");
const LATEST = "https://download.geofabrik.de/asia/india/western-zone-latest.osm.pbf";

function arg(name: string): string | undefined {
  return process.argv.find((x) => x.startsWith(`--${name}=`))?.slice(name.length + 3);
}

function md5(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = createHash("md5");
    createReadStream(file).on("data", (d) => h.update(d)).on("end", () => resolve(h.digest("hex"))).on("error", reject);
  });
}

async function download(): Promise<string> {
  mkdirSync(EXTRACT_DIR, { recursive: true });
  const res = await fetch(LATEST, { headers: { "User-Agent": USER_AGENT }, redirect: "follow" });
  if (!res.ok || !res.body) throw new Error(`Geofabrik ${res.status}`);
  const name = path.basename(new URL(res.url).pathname); // western-zone-YYMMDD.osm.pbf after the redirect
  const file = path.join(EXTRACT_DIR, name);
  await writeFile(file, Buffer.from(await res.arrayBuffer()));
  const sum = await fetch(`${res.url}.md5`, { headers: { "User-Agent": USER_AGENT } }).then((r) => (r.ok ? r.text() : ""));
  const expected = sum.split(/\s+/)[0];
  const got = await md5(file);
  if (expected && expected !== got) throw new Error(`MD5 mismatch for ${name}: ${got} ≠ ${expected}`);
  console.log(`Downloaded ${name} (${statSync(file).size} bytes, md5 ${got}${expected ? " verified" : ""})`);
  return file;
}

async function main() {
  let file = arg("file");
  if (process.argv.includes("--download")) file = await download();
  if (!file) {
    const local = existsSync(EXTRACT_DIR) ? readdirSync(EXTRACT_DIR).filter((f) => f.endsWith(".osm.pbf")).sort() : [];
    if (!local.length) throw new Error("No extract found: run with --download (or --file=...).");
    file = path.join(EXTRACT_DIR, local[local.length - 1]);
  }
  const started = Date.now();
  console.log(`Reading ${file}`);
  const r = extractMmrFeatures(file, MMR_BBOX, (m) => console.log(m));
  const out = {
    source: "OpenStreetMap contributors, ODbL — Geofabrik extract",
    extractFile: path.basename(file),
    extractMd5: await md5(file),
    bbox: MMR_BBOX,
    builtAt: new Date().toISOString(),
    stats: r.stats,
    features: r.features,
    postcodePoints: r.postcodePoints,
    placeNames: r.placeNames,
  };
  mkdirSync(GEOVERIFY_DIR, { recursive: true });
  writeFileSync(OSM_FEATURES_FILE, JSON.stringify(out));
  console.log(JSON.stringify({ ...r.stats, seconds: Math.round((Date.now() - started) / 1000), output: OSM_FEATURES_FILE }, null, 2));
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
});
