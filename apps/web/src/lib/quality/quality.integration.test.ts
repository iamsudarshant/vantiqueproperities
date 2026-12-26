/**
 * Agent Q against a real database: loader → rules/score → project_quality, the public read model's safety filters,
 * conflict reconciliation, the report and the audit sample.
 * Runs only with QUALITY_TEST_DATABASE_URL or TEST_DATABASE_URL (database name must end with _test; it is dropped and recreated).
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { resetTestDatabase } from "@/test/pg-test-db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const TEST_URL = process.env.QUALITY_TEST_DATABASE_URL ?? process.env.TEST_DATABASE_URL;
const HEADER =
  "rera_id,project_name,promoter_name,project_type,status,district,taluka,pincode,registration_date,original_completion,proposed_completion,total_units,as_of";
const ROWS = [
  "P51800046272,SUSHANKU AVENUE 36,SUSHANKU REALTY PRIVATE LIMITED,Residential / Group Housing,ongoing_extended,Mumbai Suburban,Andheri,400104,2022-06-20,2025-12-31,2026-11-30,277,2026-11-14",
  "P51800028086,72 WEST,SHETH DEVELOPERS PRIVATE LIMITED,Residential / Group Housing,completed,Mumbai Suburban,Andheri,400053,2021-01-31,2026-06-30,2027-02-28,101,2026-11-14",
  "P51700078831,ADITYA HEIGHTS,ASHAPURA DEVELOPERS,Residential / Group Housing,ongoing,Thane,Kalyan,421201,2025-01-13,2026-12-31,2027-04-30,24,2026-11-14",
];
const REF = "P51800046272";

describe.skipIf(!TEST_URL)("Agent Q quality + profile (integration)", () => {
  let db: typeof import("../db");
  let devId = 0;
  let projectId = 0;
  const env = () => ({ ...process.env, DATABASE_URL: TEST_URL!, AUTH_SECRET: process.env.AUTH_SECRET ?? "integration-test-secret-0123456789abcdef" });

  beforeAll(async () => {
    await resetTestDatabase(TEST_URL);
    process.env.DATABASE_URL = TEST_URL;
    process.env.AUTH_SECRET ??= "integration-test-secret-0123456789abcdef";
    const run = await import("../importer/run");
    const { importId } = await run.stageImport(Buffer.from([HEADER, ...ROWS].join("\n")), "fixture.csv", null);
    await run.publishImport(importId, null);
    db = await import("../db");
    const x = db.execute;

    const [r] = await db.query<{ developer_id: number; project_id: number }>("SELECT developer_id, project_id FROM rera_registrations WHERE rera_id = ?", [REF]);
    devId = Number(r.developer_id);
    projectId = Number(r.project_id);

    // Reference values from the spec (Phase 0 reference check).
    await x(
      `INSERT INTO rera_project_details (rera_id, planning_authority, land_area_sqm, sanctioned_builtup_sqm, address_line, village, cts_survey_no,
         boundary_east, boundary_west, boundary_north, boundary_south, latitude, longitude, extension_count, litigation_declared, has_financial_encumbrance, last_rera_update)
       VALUES (?, 'Municipal Corporation of Greater Mumbai', 1487.32, 12669.55, 'Goregaon West, Mumbai', 'Pahadi Goregaon', '268A/1',
         'Road', 'Plot', 'Plot', 'Road', 19.1602527, 72.8400458, 1, 0, 1, '2026-10-17 00:00:00')`,
      [REF],
    );
    await x("INSERT INTO rera_buildings (rera_id, building_name, sanctioned_floors, habitable_floors, residential_units, non_residential_units, total_units, cc_issued_upto) VALUES (?, 'Sushanku Avenue 36', 23, 22, 273, 4, 277, '22nd floor')", [REF]);
    await x(
      `INSERT INTO rera_unit_types (rera_id, building_name, apartment_type, carpet_area_sqm, total_units, booked_units) VALUES
        (?, 'Sushanku Avenue 36', '1 BHK', 30.5, 180, 120), (?, 'Sushanku Avenue 36', '2 BHK', 45.2, 93, 40), (?, 'Sushanku Avenue 36', 'Shop', 12, 4, 0)`,
      [REF, REF, REF],
    );
    await x("INSERT INTO rera_parking (rera_id, building_name, parking_type, four_wheeler, total) VALUES (?, 'Sushanku Avenue 36', 'Closed / covered', 51, 204)", [REF]);
    await x("INSERT INTO rera_professionals (rera_id, role, name, registration_no) VALUES (?, 'architect', 'Test Architect', 'CA/2010/12345')", [REF]);
    await x("INSERT INTO rera_agents (rera_id, agent_name, agent_rera_no) VALUES (?, 'Test Realty', 'A51800000001')", [REF]);
    await x(
      `INSERT INTO rera_documents (rera_id, doc_category, doc_name, uploaded_on, source_url, stored_path, sha256, text_extracted, fetch_status)
       VALUES (?, 'encumbrance', 'Secured loan document', '2025-10-17', 'https://maharerait.maharashtra.gov.in/doc/1', 'raw/maharera_documents/x.pdf', REPEAT('a',64), 'SECRET EXTRACTED TEXT', 'parsed')`,
      [REF],
    );
    await x("INSERT INTO qpr (rera_id, quarter, construction_pct, units_booked) VALUES (?, '2026-Q2', 61.5, 158), (?, '2026-Q3', 68, 160)", [REF, REF]);

    // Litigation: one accepted low-confidence, one unreviewed 0.9 (shown), one unreviewed 0.4 (hidden), one rejected 0.9 (hidden).
    await x(
      `INSERT INTO litigation (rera_id, developer_id, forum, case_no, status, next_date, parties, match_method, match_confidence, review_status) VALUES
        (?, NULL, 'maharera_complaint', 'CC00600000011111', 'Pending', '2026-12-10', 'A Buyer v. Promoter', 'rera_no', 1.00, 'pending'),
        (NULL, ?, 'consumer_commission', 'CC/1/2024', 'Disposed', NULL, 'X v. Y', 'fuzzy_name', 0.40, 'accepted'),
        (NULL, ?, 'ecourts_district', 'HIDDEN-LOW', 'Pending', NULL, 'X v. Y', 'fuzzy_name', 0.40, 'pending'),
        (NULL, ?, 'high_court', 'HIDDEN-REJECTED', 'Pending', NULL, 'X v. Y', 'legal_name', 0.90, 'rejected')`,
      [REF, devId, devId, devId],
    );
    await x("INSERT INTO pipeline_jobs (phase, agent, entity_type, entity_id, source, status, finished_at) VALUES (4, 'E', 'rera', ?, 'maharera_complaints', 'done', '2026-11-16 10:00:00')", [REF]);
    await x("INSERT INTO pipeline_jobs (phase, agent, entity_type, entity_id, source, status, finished_at) VALUES (4, 'E', 'promoter', ?, 'ecourts', 'blocked_captcha', NULL)", [String(devId)]);
    // 72 West: screened with zero hits.
    await x("INSERT INTO pipeline_jobs (phase, agent, entity_type, entity_id, source, status, finished_at) VALUES (4, 'E', 'rera', 'P51800028086', 'maharera_complaints', 'not_found', '2026-11-15 09:00:00')");

    // Promoter registry + directors + group.
    await x("UPDATE developers SET promoter_type='company', cin_or_llpin='U45200MH2015PTC000001', company_status='Active', incorporation_date='2015-03-01', registered_address='Goregaon, Mumbai', website='sushanku.example', registry_status='done', risk_flags='many_open_charges' WHERE id = ?", [devId]);
    await x("INSERT INTO directors (din, name) VALUES ('01234567','Akshat Ashok Gupta'), ('07654321','Ankush Ashok Gupta')");
    await x("INSERT INTO promoter_directors (developer_id, din, designation, appointed_on) VALUES (?, '01234567', 'Director', '2015-03-01'), (?, '07654321', 'Director', '2015-03-01')", [devId, devId]);
    await x(
      "INSERT INTO developer_groups (name, slug, linking_evidence_json) VALUES ('Sushanku group', 'sushanku-group', ?)",
      [JSON.stringify({ method: "entity_resolver", kind: "builder_group", evidence: [{ type: "shared_director:07654321", value: "07654321", confidence: 0.8, developer_ids: [devId] }, { type: "shared_pan", value: "ABCDE1234F", developer_ids: [devId] }] })],
    );
    await x("UPDATE developers SET group_id = (SELECT id FROM developer_groups WHERE slug='sushanku-group') WHERE id = ?", [devId]);

    // Market (licensed), location, media (one public, one third-party → hidden).
    await x("INSERT INTO market_listings (rera_id, portal, config_label, price_min, source_kind, rera_verified_on_page, fetched_at) VALUES (?, 'LicensedFeed', '1 BHK', 9000000, 'licensed_feed', 1, '2026-11-01')", [REF]);
    await x("INSERT INTO location_context (rera_id, poi_type, poi_name, distance_m, source) VALUES (?, 'rail_station', 'Goregaon', 900, 'osm')", [REF]);
    await x("INSERT INTO media_assets (kind, asset_type, external_url, rights, is_primary, sha256) VALUES ('image','elevation','https://example.test/a.jpg','owned',1,REPEAT('b',64)), ('image','elevation','https://portal.test/b.jpg','third_party_reference_only',0,REPEAT('c',64))");
    await x("INSERT INTO project_media (project_id, media_id, sort) SELECT ?, id, id FROM media_assets", [projectId]);

    // Provenance (row-level id "<rera>:<key>" for buildings, bare RERA ID for details).
    const [[src]] = [await db.query<{ id: number }>("SELECT id FROM sources ORDER BY id LIMIT 1")];
    await x(
      `INSERT INTO field_provenance (entity_type, entity_id, field_name, value_json, source_id, source_name, source_ref, retrieved_at, confidence, confidence_score, extraction_method) VALUES
        ('rera_project_details', ?, 'land_area_sqm', '1487.32', ?, 'MahaRERA project page (manual capture)', 'https://maharerait.maharashtra.gov.in/', '2026-11-17 08:00:00', 'verified', 1.00, 'manual'),
        ('rera_buildings', ?, 'total_units', '277', ?, 'MahaRERA project page (manual capture)', NULL, '2026-11-17 08:00:00', 'verified', 0.95, 'manual')`,
      [REF, src.id, `${REF}:Sushanku Avenue 36`, src.id],
    );

    // Conflicts for reconciliation.
    await x(
      `INSERT INTO conflict_log (entity, entity_id, field, value_a, source_a, value_b, source_b) VALUES
        ('rera_project_details', ?, 'land_area_sqm', '1487.32', 'MahaRERA project page', '1500', 'LicensedFeed'),
        ('market_listings', ?, 'carpet_area', '30.5', 'PortalA', '33', 'PortalB')`,
      [REF, REF],
    );
  }, 240_000);

  afterAll(async () => {
    await db?.pool().end();
  });

  const q = async <T,>(sql: string, params: unknown[] = []) => (await db.query<T>(sql, params));

  it("scores the reference project from all its tables and passes every rule", async () => {
    const { evaluateBatch, saveQuality } = await import("./load");
    const [r] = await evaluateBatch(q, [REF]);
    expect(r.issues).toEqual([]);
    expect(r.evaluated).toEqual(expect.arrayContaining(["unit_totals_match", "booked_le_total", "completion_order", "carpet_area_range", "coords_in_maharashtra"]));
    const byKey = Object.fromEntries(r.components.map((c) => [c.key, c]));
    expect(byKey.core.earned).toBe(40);
    expect(byKey.unitTypes.earned).toBe(15);
    expect(byKey.promoter.earned).toBe(15);
    // A case row from a forum means that forum was searched (even if the match is pending or rejected): 4 + 3 × 1.5.
    expect(byKey.litigation.earned).toBe(8.5);
    expect(byKey.media.earned).toBe(6); // public image + primary elevation; no logo
    expect(byKey.marketLocation.earned).toBe(10);
    expect(r.score).toBe(95);
    await saveQuality(q, [r]);
    const [row] = await q<{ completeness_score: number; components_json: string; issues_json: string }>("SELECT * FROM project_quality WHERE rera_id = ?", [REF]);
    expect(Number(row.completeness_score)).toBe(95);
    expect(JSON.parse(row.components_json)).toHaveLength(6);
    expect(JSON.parse(row.issues_json)).toMatchObject({ issues: [] });
  });

  it("registry-only and completed-without-OC projects score low and raise the OC rule", async () => {
    const { evaluateBatch } = await import("./load");
    const rs = await evaluateBatch(q, ["P51800028086", "P51700078831"]);
    const west = rs.find((r) => r.reraId === "P51800028086")!;
    expect(west.issues.map((i) => i.rule)).toEqual(["completed_has_oc"]);
    expect(west.components.find((c) => c.key === "litigation")!.earned).toBe(4); // screened, zero hits
    const aditya = rs.find((r) => r.reraId === "P51700078831")!;
    expect(aditya.score).toBe(21);
  });

  it("read model: details, units, documents without text, litigation filter, screening, provenance, promoter", async () => {
    const { getProjectProfile } = await import("../profile");
    const p = await getProjectProfile([REF]);
    expect(p.details[0]).toMatchObject({ landAreaSqm: 1487.32, sanctionedBuiltupSqm: 12669.55, ctsSurveyNo: "268A/1", litigationDeclared: false, hasFinancialEncumbrance: true, extensionCount: 1, lastReraUpdate: "2026-10-17" });
    expect(p.details[0].fieldProvenance.land_area_sqm).toMatchObject({ sourceName: "MahaRERA project page (manual capture)", confidence: 1, fetchedAt: "2026-11-17" });
    expect(p.provenance.buildings).toMatchObject({ confidence: 0.95 });
    expect(p.buildings[0]).toMatchObject({ sanctionedFloors: 23, habitableFloors: 22, totalUnits: 277, ccIssuedUpto: "22nd floor" });
    expect(p.unitTypes.map((u) => u.availableUnits)).toEqual([60, 53, 4]);
    expect(p.unitTypes[0].carpetAreaSqft).toBeCloseTo(328.3, 1);
    expect(p.parking[0]).toMatchObject({ fourWheeler: 51, total: 204 });

    // Documents: metadata only.
    expect(p.documents).toHaveLength(1);
    expect(JSON.stringify(p)).not.toContain("SECRET EXTRACTED TEXT");
    expect(JSON.stringify(p)).not.toContain("raw/maharera_documents");
    expect(p.documents[0]).toMatchObject({ category: "encumbrance", hasStoredCopy: true, uploadedOn: "2025-10-17" });

    // Litigation: accepted or ≥ 0.7 and not rejected; no parties.
    expect(p.litigation.map((l) => l.caseNo).sort()).toEqual(["CC/1/2024", "CC00600000011111"]);
    expect(JSON.stringify(p.litigation)).not.toContain("Buyer");
    expect(p.litigationScreening.screened).toBe(true);
    expect(p.litigationScreening.asOf).toBe("2026-11-16");
    expect(p.litigationScreening.sources.find((s) => s.code === "ecourts")?.status).toBe("blocked_captcha");

    expect(p.qpr[0].quarter).toBe("2026-Q3");
    expect(p.market).toHaveLength(1);
    expect(p.location[0]).toMatchObject({ poiType: "rail_station", distanceM: 900 });
    expect(p.assets.map((a) => a.url)).toEqual(["https://example.test/a.jpg"]);

    const pr = p.promoters[0];
    expect(pr).toMatchObject({ cinOrLlpin: "U45200MH2015PTC000001", companyStatus: "Active", riskFlags: ["many_open_charges"] });
    expect(pr.directors).toEqual([{ name: "Akshat Ashok Gupta", din: "01234567", designation: "Director" }, { name: "Ankush Ashok Gupta", din: "07654321", designation: "Director" }]);
    expect(pr.group?.evidence[0]).toBe("Shared director: Ankush Ashok Gupta (DIN 07654321)");
    expect(JSON.stringify(pr.group)).not.toContain("ABCDE1234F");

    expect(p.quality[0].score).toBe(95);
    // By project id gives the same RERA IDs.
    expect((await getProjectProfile(projectId)).reraIds).toEqual([REF]);
    expect((await getProjectProfile("P51800028086".split(","))).litigationScreening).toMatchObject({ screened: true, asOf: "2026-11-15" });
    expect((await getProjectProfile(["P51700078831"])).litigationScreening.screened).toBe(false);
  });

  it("reconciles open conflicts with MahaRERA-wins, else manual", async () => {
    const { reconcileConflicts } = await import("./reconcile");
    expect(await reconcileConflicts(q)).toEqual({ open: 2, mahareraWins: 1, manual: 1 });
    const rows = await q<{ field: string; resolution: string }>("SELECT field, resolution FROM conflict_log ORDER BY id");
    expect(rows.map((r) => r.resolution)).toEqual(["maharera_wins", "manual"]);
  });

  it("scripts: score all, write the report and a reproducible audit sample", async () => {
    const tsx = path.join("node_modules", "tsx", "dist", "cli.mjs");
    const out = mkdtempSync(path.join(os.tmpdir(), "quality-"));
    const run = (script: string, ...a: string[]) => execFileSync(process.execPath, [tsx, "--conditions=react-server", `scripts/${script}`, ...a], { env: env(), stdio: "pipe" }).toString();
    const s = JSON.parse(run("quality-score.ts", "--batch", "50").replace(/^batch.*$/gm, ""));
    expect(s.scored).toBe(3);
    run("quality-report.ts", "--out", out);
    const md = readFileSync(path.join(out, "quality_report.md"), "utf8");
    expect(md).toContain("## Fill rates by field and source");
    expect(md).toContain("| Regulatory details | land_area_sqm | MahaRERA project page (manual capture) | 1 | 3 | 33.3% |");
    expect(md).toContain("blocked_captcha");
    expect(md).toContain("## Projects below 60");
    expect(existsSync(path.join(out, "below_60.csv"))).toBe(true);
    const a1 = JSON.parse(run("quality-audit-sample.ts", "--seed", "7", "--rate", "0.5", "--out", out));
    const a2 = JSON.parse(run("quality-audit-sample.ts", "--seed", "7", "--rate", "0.5", "--out", path.join(out, "again")));
    expect(a1.projects).toBe(2);
    expect(readFileSync(a1.file, "utf8")).toBe(readFileSync(a2.file, "utf8"));
    expect(readFileSync(a1.file, "utf8").split("\r\n")[0]).toContain("auditor_verdict");
  }, 180_000); // four tsx child processes
});
