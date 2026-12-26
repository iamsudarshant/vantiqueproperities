/**
 * Wikidata (CC0) buildings inside MMR as named features for the pin matcher (../geo/osm-match).
 * One SPARQL query per run, cached on disk (data/raw/wikidata/); polite retries with backoff on 429/5xx.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { OsmFeature } from "../geo/osm-match";

export const WIKIDATA_SPARQL = "https://query.wikidata.org/sparql";
export const WIKIDATA_UA = "MMR-Property-Map/0.1 (open-data research; polite single query)";
export const MMR_BOX = { s: 18.5, w: 72.6, n: 20.25, e: 73.6 };

// building (direct instances only: its subclass tree includes temples, hotels, stations…), plus the subclass
// trees of residential building, skyscraper, apartment building, tower block / high-rise.
const DIRECT = ["Q41176"];
const TREES = ["Q11755880", "Q11303", "Q13402009", "Q18142"];
// Never project pins even when also tagged as a building: hotel, religious buildings, school, station, museum.
const EXCLUDE = ["Q27686", "Q24398318", "Q16970", "Q44539", "Q842402", "Q32815", "Q34627", "Q16560", "Q3914", "Q55488", "Q33506"];

export function buildingsQuery(box = MMR_BOX): string {
  return `SELECT ?item ?itemLabel ?coord
  (GROUP_CONCAT(DISTINCT ?clsLabel; separator="|") AS ?classes)
  (GROUP_CONCAT(DISTINCT ?alt; separator="|") AS ?alts)
  (GROUP_CONCAT(DISTINCT ?devLabel; separator="|") AS ?devs)
  (SAMPLE(?postal) AS ?postcode) WHERE {
  SERVICE wikibase:box {
    ?item wdt:P625 ?coord .
    bd:serviceParam wikibase:cornerSouthWest "Point(${box.w} ${box.s})"^^geo:wktLiteral .
    bd:serviceParam wikibase:cornerNorthEast "Point(${box.e} ${box.n})"^^geo:wktLiteral .
  }
  ?item wdt:P31 ?cls .
  { VALUES ?cls { ${DIRECT.map((q) => `wd:${q}`).join(" ")} } } UNION { ?cls wdt:P279* ?root . VALUES ?root { ${TREES.map((q) => `wd:${q}`).join(" ")} } }
  FILTER NOT EXISTS { ?item wdt:P31/wdt:P279* ?bad . VALUES ?bad { ${EXCLUDE.map((q) => `wd:${q}`).join(" ")} } }
  OPTIONAL { ?item skos:altLabel ?alt FILTER(LANG(?alt) = "en") }
  OPTIONAL { ?item (wdt:P178|wdt:P127) ?dev . ?dev rdfs:label ?devLabel FILTER(LANG(?devLabel) = "en") }
  OPTIONAL { ?item wdt:P281 ?postal }
  ?cls rdfs:label ?clsLabel FILTER(LANG(?clsLabel) = "en")
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en" . }
} GROUP BY ?item ?itemLabel ?coord`;
}

type Binding = Record<string, { value: string } | undefined>;
export type SparqlJson = { results: { bindings: Binding[] } };

const split = (v: string | undefined) => (v ? v.split("|").map((s) => s.trim()).filter(Boolean) : []);

/** Wikidata bindings → features. Items without an English label (label = QID) or coordinates are skipped. */
export function parseBuildings(json: SparqlJson): OsmFeature[] {
  const out: OsmFeature[] = [];
  const seen = new Set<string>();
  for (const b of json.results.bindings) {
    const uri = b.item?.value ?? "";
    const qid = uri.match(/Q\d+$/)?.[0];
    const name = b.itemLabel?.value?.trim();
    const m = b.coord?.value.match(/Point\(\s*([-\d.]+)\s+([-\d.]+)\s*\)/i);
    if (!qid || !name || /^Q\d+$/.test(name) || !m || seen.has(qid)) continue;
    seen.add(qid);
    const lng = Number(m[1]);
    const lat = Number(m[2]);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || isCoarseCoordinate(lat, lng)) continue;
    const pc = b.postcode?.value?.replace(/\s/g, "") ?? null;
    out.push({
      osmType: "node",
      osmId: Number(qid.slice(1)),
      name,
      lat,
      lng,
      kind: "building",
      postcode: pc && /^\d{6}$/.test(pc) ? pc : null,
      altNames: split(b.alts?.value),
      developerNames: split(b.devs?.value),
      ref: `https://www.wikidata.org/wiki/${qid}`,
    });
  }
  return out;
}

/**
 * True for coordinates recorded at whole arc-minutes (e.g. 19.0167, 72.8167 = 19°01′, 72°49′) or with
 * ≤ 2 decimals: ~1–2 km resolution, not a specific building, so never a pin.
 */
export function isCoarseCoordinate(lat: number, lng: number): boolean {
  const decimals = (x: number) => (String(x).split(".")[1] ?? "").length;
  if (decimals(lat) <= 2 && decimals(lng) <= 2) return true;
  const arcMinute = (x: number) => Math.abs(x * 60 - Math.round(x * 60)) < 0.006;
  return arcMinute(lat) && arcMinute(lng);
}

export async function fetchSparql(
  query: string,
  o: { cacheFile: string; refetch?: boolean; fetchImpl?: typeof fetch; sleep?: (ms: number) => Promise<void>; log?: (m: string) => void },
): Promise<{ json: SparqlJson; fromCache: boolean; retrievedAt: string }> {
  if (!o.refetch && existsSync(o.cacheFile)) {
    const c = JSON.parse(readFileSync(o.cacheFile, "utf8")) as { retrievedAt: string; json: SparqlJson };
    return { json: c.json, fromCache: true, retrievedAt: c.retrievedAt };
  }
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const doFetch = o.fetchImpl ?? fetch;
  let lastErr = "";
  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt > 0) {
      const wait = Math.min(120_000, 5000 * 2 ** attempt) * (0.75 + Math.random() * 0.5);
      o.log?.(`  Wikidata attempt ${attempt} failed (${lastErr}); waiting ${Math.round(wait / 1000)}s`);
      await sleep(wait);
    }
    try {
      const res = await doFetch(WIKIDATA_SPARQL, {
        method: "POST",
        headers: { "User-Agent": WIKIDATA_UA, Accept: "application/sparql-results+json", "Content-Type": "application/x-www-form-urlencoded" },
        body: `query=${encodeURIComponent(query)}`,
        signal: AbortSignal.timeout(120_000),
      });
      if (res.status === 403) throw Object.assign(new Error("Wikidata refused the request (403); stopping"), { fatal: true });
      if (!res.ok) {
        lastErr = `HTTP ${res.status}`;
        continue;
      }
      const json = (await res.json()) as SparqlJson;
      const retrievedAt = new Date().toISOString();
      mkdirSync(path.dirname(o.cacheFile), { recursive: true });
      writeFileSync(o.cacheFile, JSON.stringify({ retrievedAt, endpoint: WIKIDATA_SPARQL, query, json }));
      return { json, fromCache: false, retrievedAt };
    } catch (e) {
      if ((e as { fatal?: boolean }).fatal) throw e;
      lastErr = e instanceof Error ? e.message : String(e);
    }
  }
  throw new Error(`Wikidata query failed: ${lastErr}`);
}
