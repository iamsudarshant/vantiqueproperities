/**
 * Loads infrastructure points (metro stations, railway stations, airports) inside the MMR envelope from
 * Wikidata (CC0) via the public SPARQL endpoint. Replaces previous Wikidata-sourced features per layer.
 * Responses are cached in data/raw/wikidata/.
 *
 *   npm run geo:infra            (use cache if present)
 *   npm run geo:infra -- --refetch
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { RowDataPacket } from "mysql2/promise";
import { pool } from "../src/lib/db";
import { INFRA_GEOM_COLS, infraGeomValues } from "../src/lib/geo/geom-store";

const CACHE = path.resolve(__dirname, "..", "..", "..", "data", "raw", "wikidata");
const UA = "MMR-Property-Map/0.1 (open-data research)";
const LAYERS: Array<{ code: string; types: string[] }> = [
  { code: "metro_station", types: ["Q928830"] },
  { code: "rail_station", types: ["Q55488"] },
  { code: "airport", types: ["Q1248784", "Q644371"] },
];

type Binding = Record<string, { value: string } | undefined>;

async function sparql(name: string, q: string, refetch: boolean): Promise<Binding[]> {
  mkdirSync(CACHE, { recursive: true });
  const file = path.join(CACHE, `${name}.json`);
  if (!refetch && existsSync(file)) return JSON.parse(readFileSync(file, "utf8"));
  const url = `https://query.wikidata.org/sparql?query=${encodeURIComponent(q)}`;
  const res = await fetch(url, { headers: { Accept: "application/sparql-results+json", "User-Agent": UA } });
  if (!res.ok) throw new Error(`Wikidata ${res.status}`);
  const rows = ((await res.json()) as { results: { bindings: Binding[] } }).results.bindings;
  writeFileSync(file, JSON.stringify(rows));
  await new Promise((r) => setTimeout(r, 1500));
  return rows;
}

function status(stateLabel: string | undefined, opened: string | undefined): "operational" | "under_construction" | "proposed" | "unknown" {
  const s = (stateLabel ?? "").toLowerCase();
  if (/construction/.test(s)) return "under_construction";
  if (/planned|proposed/.test(s)) return "proposed";
  if (/abandon|closed|disused|demolish/.test(s)) return "unknown";
  if (opened) return new Date(opened) <= new Date() ? "operational" : "under_construction";
  return s ? "operational" : "unknown";
}

async function main() {
  const refetch = process.argv.includes("--refetch");
  const [[src]] = await pool().query<RowDataPacket[]>("SELECT id FROM sources WHERE code = 'wikidata'");
  for (const layer of LAYERS) {
    const q = `SELECT ?item ?itemLabel ?coord (SAMPLE(?stateLabel) AS ?state) (MIN(?opened) AS ?open) WHERE {
      VALUES ?type { ${layer.types.map((t) => `wd:${t}`).join(" ")} }
      ?item wdt:P31 ?type .
      SERVICE wikibase:box { ?item wdt:P625 ?coord .
        bd:serviceParam wikibase:cornerSouthWest "Point(72.6 18.5)"^^geo:wktLiteral .
        bd:serviceParam wikibase:cornerNorthEast "Point(73.6 20.25)"^^geo:wktLiteral . }
      OPTIONAL { ?item wdt:P5817 ?st . ?st rdfs:label ?stateLabel FILTER(lang(?stateLabel) = "en") }
      OPTIONAL { ?item wdt:P1619 ?opened }
      SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
    } GROUP BY ?item ?itemLabel ?coord`;
    const rows = await sparql(layer.code, q, refetch);
    const [[l]] = await pool().query<RowDataPacket[]>("SELECT id FROM infra_layers WHERE code = ?", [layer.code]);
    const conn = await pool().getConnection();
    try {
      await conn.beginTransaction();
      await conn.query("DELETE FROM infra_features WHERE layer_id = ? AND source_id = ?", [l.id, src.id]);
      let n = 0;
      const seen = new Set<string>();
      for (const r of rows) {
        const m = r.coord?.value.match(/Point\(([-\d.]+) ([-\d.]+)\)/);
        const qid = r.item?.value.split("/").pop();
        if (!m || !qid || seen.has(qid)) continue;
        seen.add(qid);
        const name = r.itemLabel?.value && !/^Q\d+$/.test(r.itemLabel.value) ? r.itemLabel.value : null;
        const st = status(r.state?.value, r.open?.value);
        const yr = r.open?.value ? Number(r.open.value.slice(0, 4)) : null;
        await conn.query(
          `INSERT INTO infra_features (layer_id, name, status, expected_year, ${INFRA_GEOM_COLS}, confidence, source_id, source_ref, retrieved_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'indicative', ?, ?, UTC_TIMESTAMP())`,
          [l.id, name, st, st === "operational" ? null : yr, ...infraGeomValues({ type: "Point", coordinates: [Number(m[1]), Number(m[2])] }), src.id, `https://www.wikidata.org/wiki/${qid}`],
        );
        n++;
      }
      await conn.commit();
      console.log(`${layer.code}: ${n} features`);
    } catch (e) {
      await conn.rollback();
      throw e;
    } finally {
      conn.release();
    }
  }
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => pool().end());
