/**
 * Agents E / F / H against a real database. Runs only with SOURCES_TEST_DATABASE_URL (database name must end with
 * _test; it is dropped and re-created, then migrated with scripts/migrate.ts).
 *
 *   SOURCES_TEST_DATABASE_URL=postgres://vpapp:vpapp_local@127.0.0.1:5433/vpapp_sources_test npx vitest run src/lib/sources
 */
import { resetTestDatabase } from "@/test/pg-test-db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const TEST_URL = process.env.SOURCES_TEST_DATABASE_URL;
const HEADER =
  "rera_id,project_name,promoter_name,project_type,status,district,taluka,pincode,registration_date,original_completion,proposed_completion,total_units,as_of";
const ROWS = [
  "P51800028086,72 WEST,SHETH DEVELOPERS PRIVATE LIMITED,Residential / Group Housing,ongoing_extended,Mumbai Suburban,Andheri,400053,2021-01-31,2026-06-30,2027-02-28,101,2026-11-14",
  "P52000045446,Plot No.-1 Sector -39 Taloja,CITY AND INDUSTRIAL DEVELOPMENT CORPORATION OF MAHARASHTRA LIMITED,Others,ongoing_extended,Raigarh,Panvel,410208,2022-05-18,2025-12-31,2027-12-31,7509,2026-11-14",
  "P51700078831,ADITYA HEIGHTS,ASHAPURA DEVELOPERS,Residential / Group Housing,ongoing,Thane,Kalyan,421201,2025-01-13,2026-12-31,2027-04-30,24,2026-11-14",
];

describe.skipIf(!TEST_URL)("sources: litigation, market feed, location (integration)", () => {
  let db: typeof import("../db");
  let userId: number;
  let shethId: number;

  beforeAll(async () => {
    await resetTestDatabase(TEST_URL);
    process.env.DATABASE_URL = TEST_URL;
    process.env.AUTH_SECRET ??= "integration-test-secret-0123456789abcdef";
    const run = await import("../importer/run");
    const { importId } = await run.stageImport(Buffer.from([HEADER, ...ROWS].join("\n")), "fixture.csv", null);
    await run.publishImport(importId, null);
    db = await import("../db");

    const u = await db.execute("INSERT INTO users (email, role) VALUES ('editor@example.test', 'editor')");
    userId = u.insertId;
    const [dev] = await db.query<{ id: number }>("SELECT developer_id id FROM rera_registrations WHERE rera_id = 'P51800028086'");
    shethId = Number(dev.id);
    await db.execute(
      "UPDATE developers SET promoter_type = 'company', cin_or_llpin = 'U45200MH2003PTC139925', registered_address = 'Sheth House, 12 Linking Road, Santacruz West, Mumbai 400054' WHERE id = ?",
      [shethId],
    );
    await db.execute("INSERT INTO directors (din, name) VALUES ('01234567', 'Chintan Sheth')");
    await db.execute("INSERT INTO promoter_directors (developer_id, din, designation) VALUES (?, '01234567', 'Director')", [shethId]);

    // District polygons (simplified rectangles) and pincodes.
    const areas = await db.query<{ id: number; name: string }>("SELECT id, name FROM geo_areas WHERE level = 'district' AND name IN ('Mumbai Suburban','Thane')");
    const id = (n: string) => Number(areas.find((a) => a.name === n)!.id);
    const box = (w: number, s: number, e: number, n: number) =>
      [JSON.stringify({ type: "MultiPolygon", coordinates: [[[[w, s], [e, s], [e, n], [w, n], [w, s]]]] }), w, s, e, n];
    const boundarySql = "INSERT INTO geo_boundaries (area_id, boundary, min_lng, min_lat, max_lng, max_lat) VALUES (?, ?, ?, ?, ?, ?)";
    await db.execute(boundarySql, [id("Mumbai Suburban"), ...box(72.78, 19.04, 72.98, 19.3)]);
    await db.execute(boundarySql, [id("Thane"), ...box(72.98, 19.0, 73.6, 19.6)]);
    await db.execute("UPDATE rera_registrations SET district_id = ? WHERE rera_id = 'P51800028086'", [id("Mumbai Suburban")]);
    await db.execute("UPDATE rera_registrations SET district_id = ? WHERE rera_id = 'P51700078831'", [id("Thane")]);
    await db.execute("INSERT INTO pincodes (pincode, district_id) VALUES ('400053', ?), ('421201', ?) ON DUPLICATE KEY UPDATE district_id = VALUES(district_id)", [id("Mumbai Suburban"), id("Thane")]);

    // Coordinates: 72 West in Andheri (correct); Aditya Heights placed in Mumbai Suburban although filed in Thane (wrong).
    await db.execute("INSERT INTO rera_project_details (rera_id, latitude, longitude) VALUES ('P51800028086', 19.1210, 72.8420), ('P51700078831', 19.1300, 72.9000)");
    // A station 0.6 km away, one 5 km away, a proposed one nearby (ignored), and a highway ~0.9 km east.
    await db.execute(
      `INSERT INTO infra_features (layer_id, name, status, geom, gtype, lng, lat, min_lng, min_lat, max_lng, max_lat, confidence, source_id, source_ref, retrieved_at)
       SELECT l.id, x.name, x.status, json_build_object('type', 'Point', 'coordinates', json_build_array(x.lng, x.lat))::text, 'POINT',
              x.lng, x.lat, x.lng, x.lat, x.lng, x.lat, 'indicative', l.source_id, 'https://www.wikidata.org/wiki/Q1', UTC_TIMESTAMP()
         FROM infra_layers l JOIN (
           SELECT 'Andheri' name, 'operational' status, 72.8467::float8 lng, 19.1197::float8 lat UNION ALL
           SELECT 'Far Station', 'operational', 72.8900, 19.1600 UNION ALL
           SELECT 'Proposed Stop', 'proposed', 72.8430, 19.1215
         ) x ON TRUE WHERE l.code = 'rail_station'`,
    );
    await db.execute(
      `INSERT INTO infra_features (layer_id, name, status, geom, gtype, min_lng, min_lat, max_lng, max_lat, confidence, source_id, source_ref, props_json, retrieved_at)
       SELECT l.id, 'Western Express Highway', 'operational', '{"type":"LineString","coordinates":[[72.8505,19.1],[72.8505,19.15]]}', 'LINESTRING',
              72.8505, 19.10, 72.8505, 19.15, 'indicative', l.source_id,
              'https://www.openstreetmap.org/way/123', '{"ref":"NH48","highway":"trunk"}', UTC_TIMESTAMP()
         FROM infra_layers l WHERE l.code = 'highway'`,
    );
    await db.execute(
      "INSERT INTO rera_unit_types (rera_id, building_name, apartment_type, carpet_area_sqm, total_units, booked_units) VALUES ('P51800028086','A','1BHK',40.00,40,10), ('P51800028086','A','2BHK',60.00,61,20)",
    );
  }, 240_000);

  afterAll(async () => {
    await db?.pool().end();
  });

  it("imports litigation with the spec's confidence rules; dry run writes nothing; re-import is idempotent", async () => {
    const { importLitigationCsv, listPendingLitigation, reviewLitigation } = await import("./litigation");
    const csv = [
      "forum,case_no,filing_date,parties,status,next_date,source_url,rera_id,promoter_legal_name,cin,address",
      "maharera_complaint,CC0060000001,01/02/2025,Buyer v Sheth,Pending,,https://maharera.maharashtra.gov.in/c/1,P51800028086,,,",
      "consumer_commission,CC/12/2025,2025-03-01,Buyer v Sheth Developers,Admitted,2026-12-10,https://edaakhil.nic.in/x,,Sheth Developers Pvt. Ltd.,,",
      "nclt,CP(IB)/99/2025,,,,,,,,U45200MH2003PTC139925,",
      "ecourts_district,RCS/5/2024,,,,,,,Sheth Developers Pvt Ltd,,\"Sheth House, Linking Road, Santacruz West, Mumbai 400054\"",
      "high_court,WP/7/2025,,,,,,,Sheth Developrs Private Limited,,",
      "high_court,WP/8/2025,,,,,,,Chintan Sheth,,",
      "ibbi,X/1,,,,,,,Totally Unknown Builders LLP,,",
    ].join("\n");
    const dry = await importLitigationCsv(csv, { dryRun: true, actorId: userId });
    expect(dry).toMatchObject({ matched: 5, accepted: 4, pending: 1, inserted: 0 });
    const [{ n: n0 }] = await db.query<{ n: number }>("SELECT COUNT(*) n FROM litigation");
    expect(Number(n0)).toBe(0);

    const r = await importLitigationCsv(csv, { dryRun: false, actorId: userId, fileName: "cases.csv" });
    expect(r).toMatchObject({ matched: 5, inserted: 5, accepted: 4, pending: 1 });
    expect(r.unmatched.map((u) => u.caseNo).sort()).toEqual(["WP/8/2025", "X/1"]);
    const rows = await db.query<{ case_no: string; match_method: string; match_confidence: string; review_status: string; rera_id: string | null }>(
      "SELECT case_no, match_method, match_confidence, review_status, rera_id FROM litigation ORDER BY case_no",
    );
    const by = Object.fromEntries(rows.map((x) => [x.case_no, x]));
    expect(by["CC0060000001"]).toMatchObject({ match_method: "rera_no", match_confidence: "1.00", review_status: "accepted", rera_id: "P51800028086" });
    expect(by["CC/12/2025"]).toMatchObject({ match_method: "legal_name", match_confidence: "0.70", review_status: "accepted" });
    expect(by["CP(IB)/99/2025"]).toMatchObject({ match_method: "cin_or_name_address", match_confidence: "0.90" });
    expect(by["RCS/5/2024"]).toMatchObject({ match_method: "cin_or_name_address", match_confidence: "0.90" });
    expect(by["WP/7/2025"]).toMatchObject({ match_method: "fuzzy_name", match_confidence: "0.40", review_status: "pending" });

    const again = await importLitigationCsv(csv, { dryRun: false, actorId: userId });
    expect(again).toMatchObject({ inserted: 0, updated: 5 });

    const pending = await listPendingLitigation();
    expect(pending.total).toBe(1);
    await expect(reviewLitigation(pending.rows[0].id, "rejected", "", userId)).rejects.toThrow(/why/);
    await reviewLitigation(pending.rows[0].id, "accepted", "Same company; typo in the court record", userId);
    expect((await listPendingLitigation()).total).toBe(0);
    // A later re-import keeps the human decision.
    const third = await importLitigationCsv(csv, { dryRun: false, actorId: userId });
    expect(third.keptReview).toBe(1);
    const [rev] = await db.query<{ review_status: string; reviewed_by: number }>("SELECT review_status, reviewed_by FROM litigation WHERE case_no = 'WP/7/2025'");
    expect(rev).toMatchObject({ review_status: "accepted", reviewed_by: userId });
    const audits = await db.query<{ action: string }>("SELECT action FROM audit_log WHERE action LIKE 'sources.litigation%'");
    expect(audits.map((a) => a.action)).toContain("sources.litigation_accept");
  });

  it("manual litigation entry refuses a person's name alone and accepts a company", async () => {
    const { addManualLitigation } = await import("./litigation");
    await expect(addManualLitigation({ forum: "high_court", caseNo: "WP/9/2025", sourceUrl: "https://bombayhighcourt.nic.in/x", target: "Chintan Sheth" }, userId)).rejects.toThrow(/person's name alone/);
    const r = await addManualLitigation({ forum: "high_court", caseNo: "WP/9/2025", sourceUrl: "https://bombayhighcourt.nic.in/x", target: "P51800028086" }, userId);
    expect(r.id).toBeGreaterThan(0);
    const [row] = await db.query<{ match_method: string; review_status: string; developer_id: number }>("SELECT match_method, review_status, developer_id FROM litigation WHERE id = ?", [r.id]);
    expect(row).toMatchObject({ match_method: "manual", review_status: "accepted", developer_id: shethId });
  });

  it("imports a licensed listing feed: unknown RERA numbers rejected, mismatches logged once (MahaRERA wins)", async () => {
    const { importListingFeed } = await import("./market");
    const csv = [
      "portal,listing_url,rera_no,config_label,carpet_sqft_claimed,price_min,price_max,price_per_sqft,possession_claimed,amenities",
      "LicensedFeed,https://feed.example/1,P51800028086,1 BHK,431,9000000,9500000,21000,Feb 2027,Gym|Pool",
      "LicensedFeed,https://feed.example/2,P51800028086,2 BHK,760,14000000,,,Feb 2027,",
      "LicensedFeed,https://feed.example/3,P51800028086,3 BHK,1100,,,,,",
      "LicensedFeed,https://feed.example/4,P51800099999,2 BHK,700,,,,,",
    ].join("\n");
    await expect(importListingFeed(csv, { dryRun: false, actorId: userId, licenceRef: "" })).rejects.toThrow(/licence/);
    const dry = await importListingFeed(csv, { dryRun: true, actorId: userId, licenceRef: "AGR-2026-01" });
    expect(dry).toMatchObject({ accepted: 3, inserted: 0, conflicts: 2 });
    const r = await importListingFeed(csv, { dryRun: false, actorId: userId, licenceRef: "AGR-2026-01" });
    expect(r).toMatchObject({ accepted: 3, inserted: 3, conflictsNew: 2 });
    expect(r.rejected.map((x) => x.rowNum)).toEqual([5]);
    const rows = await db.query<{ source_kind: string; rera_verified_on_page: number; licence_ref: string }>("SELECT source_kind, rera_verified_on_page, licence_ref FROM market_listings");
    expect(rows).toHaveLength(3);
    expect(rows.every((x) => x.source_kind === "licensed_feed" && Number(x.rera_verified_on_page) === 1 && x.licence_ref === "AGR-2026-01")).toBe(true);
    const conflicts = await db.query<{ field: string; source_a: string; value_a: string; value_b: string }>("SELECT field, source_a, value_a, value_b FROM conflict_log WHERE entity = 'project' AND field <> 'location' ORDER BY field");
    expect(conflicts.map((c) => c.field)).toEqual(["unit_type.carpet_area_sqft[2BHK]", "unit_type.config[3BHK]"]);
    expect(conflicts[0]).toMatchObject({ source_a: "maharera", value_a: "645.83", value_b: "760.00" });
    const again = await importListingFeed(csv, { dryRun: false, actorId: userId, licenceRef: "AGR-2026-01" });
    expect(again).toMatchObject({ inserted: 0, updated: 3, conflictsNew: 0 });
  });

  it("computes location context within 2 km and flags coordinates outside the filed district", async () => {
    const { runLocationContext } = await import("./location");
    const stats = await runLocationContext({
      osmPois: [
        { type: "school", name: "Test School", lat: 19.125, lng: 72.842, ref: "https://www.openstreetmap.org/node/1" },
        { type: "mall", name: "Far Mall", lat: 19.2, lng: 72.842, ref: "https://www.openstreetmap.org/node/2" },
      ],
    });
    expect(stats.located).toBe(2);
    expect(stats.failed).toEqual([]);
    const ctx = await db.query<{ poi_type: string; poi_name: string; distance_m: number; source: string }>(
      "SELECT poi_type, poi_name, distance_m, source FROM location_context WHERE rera_id = 'P51800028086' ORDER BY distance_m",
    );
    const names = ctx.map((c) => c.poi_name);
    expect(names).toContain("Andheri");
    expect(names).toContain("Western Express Highway NH48");
    expect(names).toContain("Test School");
    expect(names).not.toContain("Far Station");
    expect(names).not.toContain("Proposed Stop");
    expect(names).not.toContain("Far Mall");
    const andheri = ctx.find((c) => c.poi_name === "Andheri")!;
    expect(andheri.distance_m).toBeGreaterThan(450);
    expect(andheri.distance_m).toBeLessThan(650);
    const hw = ctx.find((c) => c.poi_type === "highway")!;
    expect(hw.distance_m).toBeGreaterThan(850);
    expect(hw.distance_m).toBeLessThan(950);

    const flags = await db.query<{ entity_id: string; value_a: string; source_a: string; value_b: string }>(
      "SELECT entity_id, value_a, source_a, value_b FROM conflict_log WHERE entity = 'project' AND field = 'location'",
    );
    // Filed in Thane (pincode 421201 is Thane too) but pinned inside Mumbai Suburban: one flag, not two.
    expect(flags).toEqual([expect.objectContaining({ entity_id: "P51700078831", source_a: "maharera:district", value_a: "district Thane" })]);
    expect(flags[0].value_b).toMatch(/inside Mumbai Suburban/);

    // Re-run: same rows (replaced, not duplicated), no new flags.
    const again = await runLocationContext({ osmPois: [{ type: "school", name: "Test School", lat: 19.125, lng: 72.842, ref: "x" }] });
    expect(again.flagsNew).toBe(0);
    const [{ n }] = await db.query<{ n: number }>("SELECT COUNT(*) n FROM location_context WHERE rera_id = 'P51800028086'");
    expect(Number(n)).toBe(ctx.length);
    const jobs = await db.query<{ status: string }>("SELECT status FROM pipeline_jobs WHERE phase = 5 AND agent = 'H'");
    expect(jobs.length).toBe(4); // wikidata + osm per registration
  });

  it("resolves conflicts with a note, through the review queue", async () => {
    const { listOpenConflicts, resolveConflict, conflictCounts } = await import("./review");
    const before = await conflictCounts();
    expect(before).toEqual({ location: 1, other: 2 });
    const loc = await listOpenConflicts("location");
    await expect(resolveConflict(loc.rows[0].id, "dismissed", " ", userId)).rejects.toThrow(/note/);
    await resolveConflict(loc.rows[0].id, "maharera_wins", "Pin is in the wrong district", userId);
    await expect(resolveConflict(loc.rows[0].id, "accepted_b", "x", userId)).rejects.toThrow(/already/);
    expect(await conflictCounts()).toEqual({ location: 0, other: 2 });
    const [row] = await db.query<{ resolution: string; resolution_note: string; resolved_by: number }>("SELECT resolution, resolution_note, resolved_by FROM conflict_log WHERE id = ?", [loc.rows[0].id]);
    expect(row).toMatchObject({ resolution: "maharera_wins", resolution_note: "Pin is in the wrong district", resolved_by: userId });
  });

  it("imports ready-reckoner rates idempotently", async () => {
    const { importReadyReckonerCsv, addReadyReckonerRate } = await import("./ready-reckoner");
    const csv = [
      "year,district,taluka,village,zone,rate_per_sqm,source_ref",
      "2025,Mumbai Suburban,Andheri,Andheri,23/120,215000,IGR ASR 2025-26 Mumbai Suburban p.40",
      "2025,Thane,Kalyan,Kalyan,5/12,82000,IGR ASR 2025-26 Thane p.12",
      "2025,Thane,,,,82000,",
    ].join("\n");
    const r = await importReadyReckonerCsv(csv, { dryRun: false, actorId: userId });
    expect(r).toMatchObject({ valid: 2, inserted: 2, updated: 0 });
    expect(r.errors).toHaveLength(1);
    expect(await addReadyReckonerRate({ year: "2025", district: "Thane", taluka: "Kalyan", village: "Kalyan", zone: "5/12", rate_per_sqm: "83000", source_ref: "IGR ASR 2025-26 Thane p.12 (corrigendum)" }, userId)).toBe("updated");
    const [{ n }] = await db.query<{ n: number }>("SELECT COUNT(*) n FROM ready_reckoner_rates");
    expect(Number(n)).toBe(2);
  });
});
