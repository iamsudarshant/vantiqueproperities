/**
 * Image-related OSM tags (image, wikimedia_commons, wikidata) of the OSM elements our approved pins were matched to.
 *
 * Read OFFLINE from the Geofabrik extract already on disk (data/raw/geoverify/extract/*.osm.pbf, ODbL), with the
 * existing PBF reader (src/lib/geoverify/osm-pbf.ts, imported unchanged): no Overpass or OSM API request is made.
 * One pass over the file collects only the requested element ids; the result is cached as JSON next to the extract
 * (data/raw/media-sources/osm-image-tags.json) and rebuilt when the extract changes.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { GEOVERIFY_DIR } from "../geoverify/paths";
import { readPbf, type Tags } from "../geoverify/osm-pbf";

export type OsmRef = { type: "node" | "way" | "relation"; id: number };
export type OsmImageTags = { image?: string; wikimedia_commons?: string; wikidata?: string; name?: string; building?: string; landuse?: string };

export const MEDIA_SOURCES_DIR = path.resolve(GEOVERIFY_DIR, "..", "media-sources");
export const OSM_TAGS_CACHE = path.join(MEDIA_SOURCES_DIR, "osm-image-tags.json");

/** Parse "https://www.openstreetmap.org/way/123" (the location_candidates.source_ref format). */
export function parseOsmRef(ref: string | null | undefined): OsmRef | null {
  const m = /openstreetmap\.org\/(node|way|relation)\/(\d+)/.exec(ref ?? "");
  return m ? { type: m[1] as OsmRef["type"], id: Number(m[2]) } : null;
}

export const refKey = (r: OsmRef) => `${r.type}/${r.id}`;

/** Keep only the tags this module cares about; null when none of the image-bearing tags is present. */
export function pickImageTags(t: Tags | null | undefined): OsmImageTags | null {
  if (!t) return null;
  const out: OsmImageTags = {};
  for (const k of ["image", "wikimedia_commons", "wikidata", "name", "building", "landuse"] as const) if (t[k]) out[k] = t[k];
  return out.image || out.wikimedia_commons || out.wikidata ? out : null;
}

type Cache = { extractFile: string; builtAt: string; checked: string[]; tags: Record<string, OsmImageTags> };

function latestExtract(): string | null {
  const dir = path.join(GEOVERIFY_DIR, "extract");
  if (!existsSync(dir)) return null;
  const files = readdirSync(dir).filter((f) => f.endsWith(".osm.pbf")).sort();
  return files.length ? path.join(dir, files[files.length - 1]) : null;
}

/**
 * Image tags for the given OSM elements. Elements already checked against the current extract come from the cache;
 * the rest need one pass over the extract (about a minute for the 220 MB western-zone file).
 */
export function osmImageTags(refs: OsmRef[], log: (m: string) => void = () => {}): { tags: Map<string, OsmImageTags>; extract: string | null } {
  const extract = latestExtract();
  const result = new Map<string, OsmImageTags>();
  if (!extract) {
    log("OSM: no Geofabrik extract on disk (run `npm run geoverify:osm-extract -- --download`); OSM image tags skipped.");
    return { tags: result, extract: null };
  }
  let cache: Cache | null = null;
  try {
    if (existsSync(OSM_TAGS_CACHE)) cache = JSON.parse(readFileSync(OSM_TAGS_CACHE, "utf8")) as Cache;
  } catch {
    cache = null;
  }
  if (!cache || cache.extractFile !== path.basename(extract)) cache = { extractFile: path.basename(extract), builtAt: "", checked: [], tags: {} };
  const checked = new Set(cache.checked);
  const missing = refs.filter((r) => !checked.has(refKey(r)));
  if (missing.length) {
    const want = { node: new Set<number>(), way: new Set<number>(), relation: new Set<number>() };
    for (const r of missing) want[r.type].add(r.id);
    log(`OSM: reading ${path.basename(extract)} for ${missing.length} element(s)…`);
    const visit = (type: OsmRef["type"], id: number, t: Tags | null) => {
      if (!want[type].has(id)) return;
      const picked = pickImageTags(t);
      if (picked) cache!.tags[`${type}/${id}`] = picked;
    };
    readPbf(extract, {
      node: want.node.size ? (n) => visit("node", n.id, n.tags) : undefined,
      way: want.way.size ? (w) => visit("way", w.id, w.tags) : undefined,
      relation: want.relation.size ? (r) => visit("relation", r.id, r.tags) : undefined,
    });
    for (const r of missing) checked.add(refKey(r));
    cache.checked = [...checked];
    cache.builtAt = new Date().toISOString();
    mkdirSync(MEDIA_SOURCES_DIR, { recursive: true });
    writeFileSync(OSM_TAGS_CACHE, JSON.stringify(cache));
  }
  for (const r of refs) {
    const t = cache.tags[refKey(r)];
    if (t) result.set(refKey(r), t);
  }
  return { tags: result, extract };
}
