/**
 * Infrastructure layers, "nearby" distances and the project list against a real test database.
 * Runs only with TEST_DATABASE_URL (database name must end with _test; it is recreated).
 */
import { resetTestDatabase } from "@/test/pg-test-db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const TEST_URL = process.env.TEST_DATABASE_URL;
const HEADER =
  "rera_id,project_name,promoter_name,project_type,status,district,taluka,pincode,registration_date,original_completion,proposed_completion,total_units,as_of";
// Real rows from the AskRera CSV (as_of 2026-11-14).
const ROWS = [
  "P51800028086,72 WEST,SHETH DEVELOPERS PRIVATE LIMITED,Residential / Group Housing,ongoing_extended,Mumbai Suburban,Andheri,400053,2021-01-31,2026-06-30,2027-02-28,101,2026-11-14",
  "P52000045446,Plot No.-1 Sector -39 Taloja,CITY AND INDUSTRIAL DEVELOPMENT CORPORATION OF MAHARASHTRA LIMITED,Others,ongoing_extended,Raigarh,Panvel,410208,2022-05-18,2025-12-31,2027-12-31,7509,2026-11-14",
  "P51700078831,ADITYA HEIGHTS,ASHAPURA DEVELOPERS,Residential / Group Housing,ongoing,Thane,Kalyan,421201,2025-01-13,2026-12-31,2027-04-30,24,2026-11-14",
];

describe.skipIf(!TEST_URL)("infra layers + nearby + list (integration)", () => {
  let db: typeof import("./db");

  beforeAll(async () => {
    await resetTestDatabase(TEST_URL);
    process.env.DATABASE_URL = TEST_URL;
    process.env.AUTH_SECRET ??= "integration-test-secret-0123456789abcdef";
    const run = await import("./importer/run");
    const { importId } = await run.stageImport(Buffer.from([HEADER, ...ROWS].join("\n")), "fixture.csv", null);
    await run.publishImport(importId, null);
    db = await import("./db");
    // One station (point) and one highway (line) next to it.
    await db.execute(
      `INSERT INTO infra_features (layer_id, name, status, geom, gtype, lng, lat, min_lng, min_lat, max_lng, max_lat, confidence, source_id, source_ref, retrieved_at)
       SELECT l.id, 'Andheri', 'operational', '{"type":"Point","coordinates":[72.8467,19.1197]}', 'POINT', 72.8467, 19.1197, 72.8467, 19.1197, 72.8467, 19.1197,
              'indicative', l.source_id, 'https://www.wikidata.org/wiki/Q1', UTC_TIMESTAMP()
         FROM infra_layers l WHERE l.code = 'rail_station'`,
    );
    await db.execute(
      `INSERT INTO infra_features (layer_id, name, status, geom, gtype, min_lng, min_lat, max_lng, max_lat, confidence, source_id, source_ref, props_json, retrieved_at)
       SELECT l.id, 'Western Express Highway', 'operational', '{"type":"LineString","coordinates":[[72.85,19.1],[72.856,19.12],[72.86,19.15]]}', 'LINESTRING',
              72.85, 19.10, 72.86, 19.15, 'indicative', l.source_id,
              'https://www.openstreetmap.org/way/123', '{"ref":"NH48","highway":"trunk","osm_ways":[123]}', UTC_TIMESTAMP()
         FROM infra_layers l WHERE l.code = 'highway'`,
    );
  }, 180_000);

  afterAll(async () => {
    await db?.pool().end();
  });

  it("serves the highway layer as LineStrings with {name, ref, status}", async () => {
    const { infraLayer } = await import("./infra");
    const hw = await infraLayer("highway");
    expect(hw.features).toHaveLength(1);
    const f = hw.features[0];
    expect(f.geometry.type).toBe("LineString");
    expect(f.geometry.coordinates).toEqual([[72.85, 19.1], [72.856, 19.12], [72.86, 19.15]]);
    expect(f.properties).toMatchObject({ name: "Western Express Highway", ref: "NH48", status: "operational", source: "https://www.openstreetmap.org/way/123" });
  });

  it("keeps the point-layer contract unchanged", async () => {
    const { infraLayer } = await import("./infra");
    const st = await infraLayer("rail_station");
    expect(st.features[0]).toEqual({
      type: "Feature", id: expect.any(Number), geometry: { type: "Point", coordinates: [72.8467, 19.1197] },
      properties: { name: "Andheri", status: "operational", year: null, ref: "https://www.wikidata.org/wiki/Q1" },
    });
    expect((await infraLayer("no_such_layer")).features).toEqual([]);
  });

  it("nearby distances ignore line layers (and do not crash on them)", async () => {
    const { nearbyInfra } = await import("./projects");
    const near = await nearbyInfra(19.12, 72.85);
    expect(near.map((n) => n.layer)).toEqual(["rail_station"]);
    expect(near[0].distanceM).toBeGreaterThan(0);
    expect(near[0].distanceM).toBeLessThan(1000);
  });

  it("lists projects in every sort order with their RERA IDs (two-step paging)", async () => {
    const { listProjects } = await import("./projects");
    const { parseFilters } = await import("./filters");
    for (const sort of ["relevance", "completion_asc", "completion_desc", "units_desc", "registered_desc", "name_asc"]) {
      const r = await listProjects(parseFilters({ sort }));
      expect(r.total).toBe(3);
      expect(r.items).toHaveLength(3);
      expect(r.items.every((i) => /^P\d+/.test(i.reraIds))).toBe(true);
    }
    const newest = await listProjects(parseFilters({ sort: "registered_desc" }));
    expect(newest.items.map((i) => i.reraIds)).toEqual(["P51700078831", "P52000045446", "P51800028086"]);
    const units = await listProjects(parseFilters({ sort: "units_desc" }));
    expect(units.items.map((i) => i.totalUnits)).toEqual([7509, 101, 24]);
    const page2 = await listProjects(parseFilters({ page: "2" }));
    expect(page2.items).toEqual([]);
    expect(page2.total).toBe(3);
  });
});
