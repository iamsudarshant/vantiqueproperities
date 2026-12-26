/**
 * Offline basemap for the MMR: reads only the needed vector tiles from a Protomaps daily build
 * (OpenStreetMap data, ODbL; https://docs.protomaps.com/basemaps/downloads) with HTTP range requests and
 * writes them as plain files: public/tiles/{z}/{x}/{y}.mvt (uncompressed MVT).
 *
 * Coverage: zooms 0–7 over western India (context when zoomed out), zooms 8–15 over the MMR projects
 * (72.70–73.50 E, 18.55–19.80 N). MapLibre overzooms past 15, so street level still works.
 * Polite: 6 requests at a time; tiles already on disk are skipped (re-runnable).
 *
 *   node scripts/fetch-tiles.mjs [YYYYMMDD]
 */
import { mkdirSync, existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PMTiles } from "pmtiles";

const BUILD = process.argv[2] ?? "20261203";
const URL_ = `https://build.protomaps.com/${BUILD}.pmtiles`;
const OUT = path.resolve(import.meta.dirname, "../public/tiles");
const WIDE = [68.0, 15.0, 78.0, 23.0];
const MMR = [72.7, 18.55, 73.5, 19.8];

const lon2x = (lon, z) => Math.floor(((lon + 180) / 360) * 2 ** z);
const lat2y = (lat, z) => {
  const r = (lat * Math.PI) / 180;
  return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z);
};

const jobs = [];
for (let z = 0; z <= 15; z++) {
  const [w, s, e, n] = z <= 7 ? WIDE : MMR;
  for (let x = lon2x(w, z); x <= lon2x(e, z); x++) for (let y = lat2y(n, z); y <= lat2y(s, z); y++) jobs.push([z, x, y]);
}
console.log(`${jobs.length} tiles from ${URL_}`);

const pm = new PMTiles(URL_);
const header = await pm.getHeader();
console.log(`archive zooms ${header.minZoom}-${header.maxZoom}, tile compression ${header.tileCompression}`);

let done = 0, written = 0, empty = 0, bytes = 0, failed = 0;
async function worker() {
  while (jobs.length) {
    const [z, x, y] = jobs.shift();
    const file = path.join(OUT, String(z), String(x), `${y}.mvt`);
    if (existsSync(file)) { done++; continue; }
    for (let attempt = 1; attempt <= 4; attempt++) {
      try {
        const r = await pm.getZxy(z, x, y);
        if (r?.data) {
          mkdirSync(path.dirname(file), { recursive: true });
          writeFileSync(file, Buffer.from(r.data));
          written++;
          bytes += r.data.byteLength;
        } else empty++;
        break;
      } catch (err) {
        if (attempt === 4) { failed++; console.error(`failed ${z}/${x}/${y}: ${err.message}`); }
        else await new Promise((res) => setTimeout(res, 1000 * attempt));
      }
    }
    if (++done % 500 === 0) console.log(`${done} done · ${written} written · ${(bytes / 1048576).toFixed(1)} MB`);
  }
}
await Promise.all(Array.from({ length: 6 }, worker));
console.log(`finished: ${written} written, ${empty} empty, ${failed} failed, ${(bytes / 1048576).toFixed(1)} MB`);
if (failed) process.exitCode = 1;
