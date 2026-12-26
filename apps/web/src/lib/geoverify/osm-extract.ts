/**
 * Named buildings / residential estates and postcode-bearing features inside MMR, read from a Geofabrik
 * OSM extract (ODbL). Produces the same `OsmFeature` shape as the Overpass pilot (`scripts/osm-locate.ts`,
 * query `nwr["name"]["building"]` + `nwr["name"]["landuse"="residential"]`, `out center`), so the shared
 * matcher in `src/lib/geo/osm-match.ts` scores both identically. Ways/relations get the centre of their
 * bounding box, as Overpass `out center` does.
 *
 * Three passes over the file keep memory bounded: relations → ways → nodes.
 */
import { classifyOsmTags, osmAltNames, osmDeveloperTags, type OsmFeature } from "../geo/osm-match";
import { readPbf, type Tags } from "./osm-pbf";

export type BBox = { s: number; w: number; n: number; e: number };
/** Same envelope as the Overpass pilot. */
export const MMR_BBOX: BBox = { s: 18.5, w: 72.6, n: 20.25, e: 73.6 };

export type PostcodePoint = { lat: number; lng: number; postcode: string };

export type ExtractFeature = OsmFeature & { wikidata?: string };

export type ExtractResult = {
  features: ExtractFeature[];
  postcodePoints: PostcodePoint[];
  /** Names of OSM places (suburb, village, town…) inside the box: a project "matching" one of these is a locality, not a site. */
  placeNames: string[];
  stats: Record<string, number>;
};

const PLACE_TYPES = new Set([
  "city", "town", "village", "hamlet", "suburb", "neighbourhood", "quarter", "locality", "isolated_dwelling", "borough", "city_block", "island", "plot",
]);

/** Names of a place=* element (name + English/alt/old names). */
export function placeNamesOf(t: Tags | null | undefined): string[] {
  if (!t || !t.place || !PLACE_TYPES.has(t.place)) return [];
  return ["name", "name:en", "alt_name", "old_name", "official_name"].flatMap((k) => (t[k] ? t[k].split(";") : [])).map((x) => x.trim()).filter(Boolean);
}

const inBox = (b: BBox, lat: number, lng: number) => lat >= b.s && lat <= b.n && lng >= b.w && lng <= b.e;

/** The Overpass pilot's selection: a name plus building=* or landuse=residential. */
export function isNamedCandidate(t: Tags | null | undefined): boolean {
  return !!t && !!t.name && (!!t.building || t.landuse === "residential");
}

export function normPostcode(v: string | undefined): string | null {
  const pc = v?.replace(/\s/g, "") ?? "";
  return /^[1-9]\d{5}$/.test(pc) ? pc : null;
}

function toFeature(type: OsmFeature["osmType"], id: number, lat: number, lng: number, t: Tags): ExtractFeature {
  return {
    osmType: type,
    osmId: id,
    name: t.name,
    lat: Math.round(lat * 1e7) / 1e7,
    lng: Math.round(lng * 1e7) / 1e7,
    kind: classifyOsmTags(t),
    postcode: normPostcode(t["addr:postcode"]),
    altNames: osmAltNames(t),
    developerNames: osmDeveloperTags(t),
    ...(t.wikidata ? { wikidata: t.wikidata } : {}),
  };
}

export function extractMmrFeatures(file: string, box: BBox = MMR_BBOX, log: (m: string) => void = () => {}): ExtractResult {
  const progress = (label: string) => (read: number, total: number) => log(`  ${label}: ${Math.round((read / total) * 100)}%`);

  // Pass 1 — relations: named multipolygon buildings/estates; remember their outer member ways.
  const rels: Array<{ id: number; tags: Tags; ways: number[] }> = [];
  const memberWays = new Set<number>();
  readPbf(
    file,
    {
      relation: (r) => {
        if (!isNamedCandidate(r.tags)) return;
        const ways = r.members.filter((m) => m.type === "way" && (m.role === "outer" || m.role === "")).map((m) => m.ref);
        if (!ways.length) return;
        rels.push({ id: r.id, tags: r.tags, ways });
        for (const w of ways) memberWays.add(w);
      },
    },
    progress("relations"),
  );

  // Pass 2 — ways: named candidates (all refs, for the bbox centre), relation members (all refs), and
  // postcode-only ways (first ref only, a position for the postcode check).
  const ways = new Map<number, { refs: number[]; tags: Tags | null; postcodeOnly: boolean }>();
  const needed = new Set<number>();
  readPbf(
    file,
    {
      way: (w) => {
        const cand = isNamedCandidate(w.tags);
        const member = memberWays.has(w.id);
        const pc = normPostcode(w.tags["addr:postcode"]);
        const place = placeNamesOf(w.tags).length > 0;
        if (!cand && !member && !pc && !place) return;
        const refs = cand || member ? w.refs : w.refs.slice(0, 1);
        ways.set(w.id, { refs, tags: cand || pc || place ? w.tags : null, postcodeOnly: !cand && !member });
        for (const n of refs) needed.add(n);
      },
    },
    progress("ways"),
  );

  // Pass 3 — nodes: coordinates of needed refs; tagged nodes inside the box.
  const coords = new Map<number, number>(); // id → index into lat/lng arrays
  const lats: number[] = [];
  const lngs: number[] = [];
  const features: ExtractFeature[] = [];
  const postcodePoints: PostcodePoint[] = [];
  const placeNames = new Set<string>();
  readPbf(
    file,
    {
      node: (n) => {
        if (needed.has(n.id)) {
          coords.set(n.id, lats.length);
          lats.push(n.lat);
          lngs.push(n.lng);
        }
        if (!n.tags || !inBox(box, n.lat, n.lng)) return;
        for (const pn of placeNamesOf(n.tags)) placeNames.add(pn);
        if (isNamedCandidate(n.tags)) features.push(toFeature("node", n.id, n.lat, n.lng, n.tags));
        const pc = normPostcode(n.tags["addr:postcode"]);
        if (pc) postcodePoints.push({ lat: n.lat, lng: n.lng, postcode: pc });
      },
    },
    progress("nodes"),
  );

  const bboxCentre = (refs: number[]): { lat: number; lng: number } | null => {
    let s = 90, n = -90, w = 180, e = -180, hit = 0;
    for (const r of refs) {
      const i = coords.get(r);
      if (i === undefined) continue;
      hit++;
      s = Math.min(s, lats[i]);
      n = Math.max(n, lats[i]);
      w = Math.min(w, lngs[i]);
      e = Math.max(e, lngs[i]);
    }
    return hit ? { lat: (s + n) / 2, lng: (w + e) / 2 } : null;
  };

  for (const [id, w] of ways) {
    const c = bboxCentre(w.refs);
    if (!c || !inBox(box, c.lat, c.lng)) continue;
    for (const pn of placeNamesOf(w.tags)) placeNames.add(pn);
    if (w.tags && !w.postcodeOnly) features.push(toFeature("way", id, c.lat, c.lng, w.tags));
    const pc = normPostcode(w.tags?.["addr:postcode"]);
    if (pc) postcodePoints.push({ lat: c.lat, lng: c.lng, postcode: pc });
  }
  for (const r of rels) {
    const c = bboxCentre(r.ways.flatMap((wid) => ways.get(wid)?.refs ?? []));
    if (!c || !inBox(box, c.lat, c.lng)) continue;
    features.push(toFeature("relation", r.id, c.lat, c.lng, r.tags));
    const pc = normPostcode(r.tags["addr:postcode"]);
    if (pc) postcodePoints.push({ lat: c.lat, lng: c.lng, postcode: pc });
  }

  return {
    features,
    postcodePoints,
    placeNames: [...placeNames].sort(),
    stats: {
      placeNames: placeNames.size,
      candidateRelations: rels.length,
      waysKept: ways.size,
      nodeRefsResolved: coords.size,
      featuresInBox: features.length,
      projectKindFeatures: features.filter((f) => f.kind !== "other").length,
      postcodePoints: postcodePoints.length,
    },
  };
}
