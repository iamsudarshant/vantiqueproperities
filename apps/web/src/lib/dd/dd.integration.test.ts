/**
 * Due-diligence pipeline against a real test database (scan → import + overlay → consolidate → merge → risk → queries).
 * Runs only with DD_TEST_DATABASE_URL or TEST_DATABASE_URL (database name must end with _test; it is dropped and recreated), e.g.
 *   DD_TEST_DATABASE_URL=postgres://vpapp:vpapp_local@127.0.0.1:5433/vpapp_dd_test npx vitest run src/lib/dd
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { resetTestDatabase } from "@/test/pg-test-db";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const TEST_URL = process.env.DD_TEST_DATABASE_URL ?? process.env.TEST_DATABASE_URL;
const HEADER =
  "rera_id,project_name,promoter_name,project_type,status,district,taluka,pincode,registration_date,original_completion,proposed_completion,total_units,as_of";
const ROWS = [
  "P51800046272,SUSHANKU AVENUE 36,SUSHANKU REALTY PRIVATE LIMITED,Residential / Group Housing,ongoing_extended,Mumbai Suburban,Andheri,400104,2022-06-20,2025-12-31,2026-11-30,277,2026-11-14",
  "P51800000373,SUDARSHAN LANDS END,JAGJIT ESTATE AND DEVLOPMENT CO PRIVATE LIMITED,Residential / Group Housing,completed,Mumbai Suburban,Borivali,400095,2017-07-15,2018-11-30,2019-11-30,74,2026-11-14",
];

const VIEW = (id: string, copy = false) => `maharerait.maharashtra.gov.in_public_project_view_${id}${copy ? " (1)" : ""}.png`;

function payload(file: string, over: Record<string, unknown> = {}) {
  return {
    file, viewId: "1309", image: { kind: "screenshot", width: 1463, height: 1500, tilesRead: 2 },
    basic: { _tile: 0, registrationNumber: "P51800000373", registrationDate: "15/07/2017", projectStatus: "Completed", projectName: "Sudarshan Lands End",
      originalCompletion: "30/11/2018", revisedCompletion: "30/11/2019", planningAuthority: "Others", planningAuthorityFullName: "" },
    land: { _tile: 0, ctsSurveyNo: "1447,1459,1460", approvedLayoutAreaSqm: "1601.3", projectLandAreaSqm: "1601.3", permissibleBuiltupSqm: "4263.27", sanctionedBuiltupSqm: "4263.27", rgOpenSpaceSqm: "1319.52" },
    ccNa: { _tile: 0, rows: [{ issuedTo: "", inNameOf: "", date: "", document: "view icon" }] },
    address: { _tile: 1, address: "1447,1459,1460", street: "Malwani", locality: "Malwani", state: "MAHARASHTRA", district: "Mumbai Suburban", taluka: "Borivali", village: "Borivali",
      pincode: "400095", boundaryEast: "1449", boundaryWest: "ROAD", boundarySouth: "1458", boundaryNorth: "1446", longitude: "72.819704300000000", latitude: "19.188802300000000" },
    promoter: { _tile: 1, type: "Company", name: "Jagjit estate & Devlopment Co. Pvt. Ltd", cinNumber: "U45200MH1990PTC055555" },
    directors: { _tile: 1, rows: [{ name: "Amrik Singh Nagpal", designation: "Director" }, { name: "Amrik Singh Nagpal", designation: "Director" }] },
    landowners: { _tile: 1, typesChecked: ["Promoter"], rows: [] },
    promoterDocuments: { _tile: 2, rows: [{ type: "Legal Title report", uploadedAt: "31/05/2017, 1:49 PM", fileName: "Title.pdf" }] },
    investorOtherThanPromoter: { _tile: 2, answer: "No" },
    litigation: { _tile: 2, answer: "No", rows: [] },
    buildings: { _tile: 3, rows: [{ name: "SUDARSHAN LANDS END", wing: "NA", sanctionedFloors: "27" }], total: "1" },
    units: { _tile: 3, rows: [{ building: "SUDARSHAN LANDS END", apartmentType: "1BEDREFUGE", carpetAreaSqm: "49.1", count: "1" }, { building: "SUDARSHAN LANDS END", apartmentType: "2BEDGRANDE", carpetAreaSqm: "62.42", count: "16" }] },
    parking: { _tile: 3, buildings: [{ building: "SUDARSHAN LANDS END", rows: [{ type: "Open Space", twoWheeler: "0", fourWheeler: "0", vehicleBus: "0", visitor: "0", total: "1", allotted2w: "0", allotted4w: "0" }] }] },
    technicalDocuments: { _tile: 4, rows: [{ type: "Layout Approval", fileName: "IOD.pdf" }, { type: "Building Plan Approval", fileName: "IOD.pdf" }] },
    bank: { _tile: 4, name: null, ifsc: "MAHB0000164", designatedCollectionAccount: "XXXXXXXX9876" },
    financialEncumbrance: { _tile: 4, answer: "Yes", rows: [] },
    conveyance: { _tile: 5, legalEntity: "", legalSociety: "" },
    complaints: { _tile: 5, rows: [{ complaintNo: "CC006000000194819", date: "06/11/2020", complainant: "Arvind Ramteke", respondent: "Jagjit Estate & Devlopment Co Pvt Ltd", status: "Hearing Scheduled" }] },
    appeals: { _tile: 5, rows: [] },
    unreadable: [
      { field: "bank.name", tile: 4, reason: "covered by MahaRERA floating banner", candidate: "HDFC" },
      { field: "financialEncumbrance.rows", tile: 4, reason: "covered by MahaRERA floating banner", candidate: null },
    ],
    otherObservations: [],
    ...over,
  };
}

describe.skipIf(!TEST_URL)("due-diligence pipeline (integration)", () => {
  let db: typeof import("../db");
  let tmp = "";
  const ADMIN = 1;

  beforeAll(async () => {
    await resetTestDatabase(TEST_URL);
    process.env.DATABASE_URL = TEST_URL;
    process.env.AUTH_SECRET ??= "integration-test-secret-0123456789abcdef";
    const run = await import("../importer/run");
    const { importId } = await run.stageImport(Buffer.from([HEADER, ...ROWS].join("\n")), "fixture.csv", null);
    await run.publishImport(importId, null);
    db = await import("../db");
    await db.execute("INSERT INTO users (id, email, role) VALUES (1, 'admin@example.test', 'admin')");

    // Fixture folders: two captures of 1309 (the copy shows the encumbrance row), a duplicate, an unknown registration,
    // a non-MahaRERA image, an archive.
    tmp = mkdtempSync(path.join(os.tmpdir(), "dd-it-"));
    const projects = path.join(tmp, "projects"), extract = path.join(tmp, "extract");
    mkdirSync(path.join(projects, "sub"), { recursive: true });
    mkdirSync(path.join(extract, "json"), { recursive: true });
    mkdirSync(path.join(extract, "verification"), { recursive: true });
    const png = (seed: number) => sharp({ create: { width: 60, height: 80, channels: 3, background: { r: seed, g: 10, b: 20 } } }).png().toBuffer();
    writeFileSync(path.join(projects, VIEW("1309")), await png(1));
    writeFileSync(path.join(projects, VIEW("1309", true)), await png(2));
    writeFileSync(path.join(projects, "sub", "dup.png"), await png(1));
    writeFileSync(path.join(projects, VIEW("99999")), await png(3));
    writeFileSync(path.join(projects, "holiday.jpg"), await png(4));
    writeFileSync(path.join(projects, "bundle.zip"), Buffer.from("PK\u0003\u0004 not executed"));
    writeFileSync(path.join(extract, "json", "1309.json"), JSON.stringify(payload(VIEW("1309"))));
    writeFileSync(path.join(extract, "json", "1309_copy.json"), JSON.stringify(payload(VIEW("1309", true), {
      financialEncumbrance: { _tile: 5, answer: "Yes", rows: [{ assetDetailsId: "200076271879", lender: "ADITYA BIRLA HOUSING FINANCE LIMITED", chargeHolder: "ADITYA BIRLA HOUSING FINANCE LIMITED", securedAmount: "750000000", availableInCersai: "Yes" }] },
      unreadable: [{ field: "bank.name", tile: 4, reason: "covered by MahaRERA floating banner", candidate: null }],
    })));
    writeFileSync(path.join(extract, "json", "99999.json"), JSON.stringify(payload(VIEW("99999"), { basic: { _tile: 0, registrationNumber: "PR1180009999999", projectName: "Unknown Towers" } })));
    writeFileSync(path.join(extract, "verification", "1309.json"), JSON.stringify({
      file: VIEW("1309"), checks: [
        { field_path: "basic.projectName", extracted: "Sudarshan Lands End", observed: "Sudarshan Lands End", verdict: "confirmed", tile: 0, note: "" },
        { field_path: "promoter.type", extracted: "Company", observed: null, verdict: "not_present", tile: 1, note: "inferred" },
        { field_path: "address.locality", extracted: "Malwani", observed: "Malwani West", verdict: "corrected", tile: 1, note: "" },
        { field_path: "units.rows.length", extracted: "2", observed: "2", verdict: "confirmed", tile: 3, note: "" },
      ],
    }));
    process.env.DD_PROJECTS_DIR = projects;
    process.env.DD_EXTRACT_DIR = extract;
  }, 240_000);

  afterAll(async () => {
    if (tmp) rmSync(tmp, { recursive: true, force: true });
    await db?.pool().end();
  });

  it("scans, imports, applies the overlay, consolidates, merges, assesses and serves the dossier", async () => {
    const { scanProjects } = await import("./inventory");
    const { importSessionJsons, importVerification } = await import("./import");
    const { consolidate, writeDiscrepancies } = await import("./consolidate");
    const { mergeProject } = await import("./merge");
    const { computeAndStoreRisk } = await import("./risk-store");
    const q = await import("./queries");
    const review = await import("./review");
    const { approveCandidate } = await import("../locations");

    /* Stage 1 */
    const s1 = await scanProjects();
    expect(s1).toMatchObject({ files: 6, inserted: 6, duplicates: 1 });
    expect(await scanProjects()).toMatchObject({ inserted: 0, unchanged: 6, duplicates: 1 });
    const [zip] = await db.query<{ status: string; classification: string }>("SELECT status, classification FROM source_files WHERE ext = '.zip'");
    expect(zip).toEqual({ status: "skipped", classification: "archive_listed_only" });

    /* Stage 2 import (idempotent) + overlay */
    const imp = await importSessionJsons();
    expect(imp).toMatchObject({ inserted: 3, unmatched: [], errors: [] });
    expect((await importSessionJsons()).inserted).toBe(0);
    const ov = await importVerification();
    expect(ov).toMatchObject({ applied: 1, confirmed: 1, rejected: 2, added: 1, ignored: 1 });
    expect((await importVerification()).applied).toBe(0);
    const [cls] = await db.query<{ classification: string; related_rera_id: string; needs_recapture: number }>(
      "SELECT classification, related_rera_id, needs_recapture FROM source_files WHERE rel_path = ?", [VIEW("1309")],
    );
    expect(cls).toMatchObject({ classification: "maharera_project_page", related_rera_id: "P51800000373", needs_recapture: 1 });
    const [acct] = await db.query<{ normalized_value: string | null; is_sensitive: number }>("SELECT normalized_value, is_sensitive FROM extracted_fields WHERE field_path = 'bank.designatedCollectionAccount' LIMIT 1");
    expect(acct).toEqual({ normalized_value: null, is_sensitive: 1 });

    /* Stages 4–5 */
    const { projects, shared } = await consolidate();
    expect(projects.map((p) => p.registrationNo).sort()).toEqual(["P51800000373", "PR1180009999999"]);
    const p373 = projects.find((p) => p.registrationNo === "P51800000373")!;
    expect(p373.captures).toHaveLength(2);
    expect(p373.capture.encumbrance.rows).toHaveLength(1); // complementary: legible capture wins
    expect(p373.conflicts.map((c) => c.field)).toContain("address.locality"); // overlay-corrected vs the copy
    expect(shared.size).toBe(1); // same coordinates on the unknown registration fixture
    const disc = await writeDiscrepancies(projects, shared);
    expect(disc.written).toBeGreaterThan(0);
    expect((await writeDiscrepancies(projects, shared)).written).toBe(0);

    /* Stage 8: dry-run writes nothing */
    const counts = async () => (await db.query<{ n: number }>("SELECT (SELECT COUNT(*) FROM rera_project_details) + (SELECT COUNT(*) FROM rera_unit_types) + (SELECT COUNT(*) FROM field_provenance) + (SELECT COUNT(*) FROM location_candidates) + (SELECT COUNT(*) FROM audit_log WHERE action LIKE 'dd.merge%') n"))[0].n;
    const before = await counts();
    const dry = await mergeProject(p373, { dryRun: true, userId: ADMIN });
    expect(dry.changes.length).toBeGreaterThan(10);
    expect(await counts()).toBe(before);

    const applied = await mergeProject(p373, { dryRun: false, userId: ADMIN });
    expect(applied.changes.length).toBe(dry.changes.length);
    const again = await mergeProject(p373, { dryRun: false, userId: ADMIN });
    expect(again.changes).toEqual([]);

    const [d] = await db.query<Record<string, unknown>>("SELECT * FROM rera_project_details WHERE rera_id = 'P51800000373'");
    expect(Number(d.land_area_sqm)).toBe(1601.3);
    expect(d.original_completion).toBe("2018-11-30");
    expect(d.promoter_type_text).toBeNull(); // overlay: not_present → never merged
    expect(d.locality).toBeNull(); // differing captures → conflict, not merged
    expect(d.bank_name).toBeNull(); // unreadable → never merged
    expect(Number(d.has_financial_encumbrance)).toBe(1);
    expect(await db.query("SELECT 1 FROM rera_unit_types WHERE rera_id = 'P51800000373'")).toHaveLength(2);
    expect(await db.query("SELECT 1 FROM rera_encumbrances WHERE rera_id = 'P51800000373'")).toHaveLength(1);
    expect(await db.query("SELECT 1 FROM rera_promoter_persons WHERE rera_id = 'P51800000373'")).toHaveLength(1);
    const [lit] = await db.query<{ forum: string; review_status: string; entry_kind: string }>("SELECT forum, review_status, entry_kind FROM litigation WHERE rera_id = 'P51800000373'");
    expect(lit).toEqual({ forum: "maharera_complaint", review_status: "pending", entry_kind: "project_file" });
    const [prov] = await db.query<{ source_type: string; source_file_id: number; source_tile: string; extraction_method: string }>(
      "SELECT source_type, source_file_id, source_tile, extraction_method FROM field_provenance WHERE entity_type = 'rera_project_details' AND field_name = 'land_area_sqm' AND is_current = 1",
    );
    expect(prov).toMatchObject({ source_type: "project_file", source_tile: "0", extraction_method: "image_vision" });
    expect((await db.query("SELECT 1 FROM audit_log WHERE action LIKE 'dd.merge%'")).length).toBeGreaterThan(5);

    // Shared coordinates → no candidate, location research instead.
    expect(applied.location.action).toBe("flagged");
    expect(await db.query("SELECT 1 FROM research_findings WHERE rera_id = 'P51800000373' AND finding_type = 'location_check'")).toHaveLength(1);

    // Unknown registration → candidate list only.
    const unknown = await mergeProject(projects.find((p) => p.registrationNo === "PR1180009999999")!, { dryRun: false, userId: ADMIN });
    expect(unknown.newProjectCandidate).toBe(true);
    expect(await db.query("SELECT 1 FROM dd_new_project_candidates WHERE registration_no = 'PR1180009999999'")).toHaveLength(1);
    expect(await db.query("SELECT 1 FROM rera_registrations WHERE rera_id = 'PR1180009999999'")).toHaveLength(0);

    // Without the shared fixture, the coordinates become a screenshot candidate (no centroid known → 0.75), approvable.
    const solo = (await consolidate({ reraId: "P51800000373" })).projects[0];
    const loc = await mergeProject({ ...solo, sharedCoordinate: false }, { dryRun: false, userId: ADMIN, only: "location" });
    expect(loc.location.action).toBe("candidate");
    const [cand] = await db.query<{ id: number; method: string; score: string; status: string }>("SELECT id, method, score, status FROM location_candidates");
    expect(cand).toMatchObject({ method: "maharera_screenshot", status: "pending" });
    expect(Number(cand.score)).toBe(0.75);
    await approveCandidate(Number(cand.id), ADMIN);
    const [proj] = await db.query<{ location_status: string; lat: string }>("SELECT p.location_status, p.lat FROM projects p JOIN rera_registrations r ON r.project_id = p.id WHERE r.rera_id = 'P51800000373'");
    expect(proj.location_status).toBe("geocoded");
    expect(Number(proj.lat)).toBeCloseTo(19.188802, 5);

    /* Never downgrade: a higher-confidence manual capture is kept, conflict logged unresolved. */
    const { seedPilotReference } = await import("../rera-profile/reference");
    await seedPilotReference();
    const fake = (await consolidate({ reraId: "P51800000373" })).projects[0];
    const other = { ...fake, registrationNo: "P51800046272", sharedCoordinate: true };
    const r46 = await mergeProject(other, { dryRun: false, userId: ADMIN });
    const [d46] = await db.query<{ land_area_sqm: string }>("SELECT land_area_sqm FROM rera_project_details WHERE rera_id = 'P51800046272'");
    expect(Number(d46.land_area_sqm)).toBe(1487.32);
    expect(r46.conflicts.some((c) => c.field === "rera_project_details.land_area_sqm")).toBe(true);
    const [cl] = await db.query<{ resolution: string | null }>("SELECT resolution FROM conflict_log WHERE entity = 'rera_project_details' AND entity_id = 'P51800046272' AND field = 'land_area_sqm'");
    expect(cl.resolution).toBeNull();

    /* Stage 9–10 */
    const risk = await computeAndStoreRisk("P51800000373");
    expect(risk.stored).toBe(true);
    expect(risk.report.dealBreakers).toEqual([]); // encumbrance rows legible in the copy → not "Yes with no detail"
    expect((await computeAndStoreRisk("P51800000373")).stored).toBe(false);

    /* Queries */
    const sum = await q.getSourceFilesSummary();
    expect(sum).toMatchObject({ total: 6, images: 5, duplicates: 1 });
    const list = await q.listSourceFiles({ reraId: "P51800000373" });
    expect(list.total).toBe(2);
    const detail = await q.getFileDetail(list.rows[0].id);
    expect(detail!.fields.find((f) => f.fieldPath === "bank.designatedCollectionAccount")!.original).toBe(q.SENSITIVE_PLACEHOLDER);
    expect(JSON.stringify(detail)).not.toContain("XXXXXXXX9876");
    expect(detail!.fields.find((f) => f.fieldPath === "land.projectLandAreaSqm")!.sqft).toBe(17236.25);
    const dossier = await q.getProjectDossier("P51800000373", { team: true });
    expect(Object.keys(dossier!.modules)).toEqual([...q.DOSSIER_MODULES]);
    for (const m of Object.values(dossier!.modules)) expect(["ok", "missing"]).toContain(m.status);
    expect(dossier!.modules.land.status).toBe("ok");
    expect(dossier!.modules.finalRecommendation.status).toBe("ok");
    const pub = await q.getProjectDossier("P51800000373", { team: false });
    expect(pub!.modules.finalRecommendation).toEqual({ status: "missing", reason: "Team only." });
    expect(JSON.stringify(pub!.modules.riskAssessment)).not.toMatch(/BUY|HOLD/);
    expect(JSON.stringify(dossier)).not.toContain("XXXXXXXX9876");
    const empty = await q.getProjectDossier("P51800046272", { team: false });
    expect(empty!.modules.sourceFiles.status).toBe("missing");

    /* Review */
    const field = detail!.fields.find((f) => f.fieldPath === "land.ctsSurveyNo")!;
    await review.setFieldStatus(field.id, "verified", ADMIN, "checked against tile 0");
    const [ef] = await db.query<{ verification_status: string; verified_by: number; original_value: string }>("SELECT verification_status, verified_by, original_value FROM extracted_fields WHERE id = ?", [field.id]);
    expect(ef).toEqual({ verification_status: "verified", verified_by: ADMIN, original_value: "1447,1459,1460" });
    const preview = await review.applyToProject("P51800000373", ADMIN, { dryRun: true });
    expect(preview.riskVersion).toBeNull();
  }, 240_000);

  it("records manual checks (court search, MCA charges, findings), recomputes risk and keeps pending records off the public dossier", async () => {
    const mc = await import("./manual-checks");
    const q = await import("./queries");
    const { latestRisk } = await import("./risk-store");
    const RERA = "P51800000373";
    const before = await latestRisk(RERA);
    expect(before).not.toBeNull();
    const signal = (r: NonNullable<typeof before>["report"], id: string) => r.categories.flatMap((c) => c.signals).find((s) => s.id === id);
    expect(signal(before!.report, "charges")!.known).toBe(false);

    // Court-record search → accepted research finding (finding_type court_search), audited, risk recomputed.
    await mc.recordCourtSearch(RERA, { sources: ["eCourts", "Bombay High Court", "NCLT"], searchedOn: "2026-11-18", result: "none", cases: "", sourceUrl: "https://services.ecourts.gov.in/", sourceName: "eCourts", note: null }, ADMIN);
    const r1 = await mc.recomputeRisk(RERA);
    expect(r1.stored).toBe(true);
    expect(r1.version).toBe(before!.version + 1);
    const [cs] = await db.query<{ review_status: string; nature: string }>("SELECT review_status, nature FROM research_findings WHERE rera_id = ? AND finding_type = 'court_search'", [RERA]);
    expect(cs).toEqual({ review_status: "accepted", nature: "informational" });
    expect(r1.reasons.join(" ")).not.toMatch(/court-record search\)/);

    // MCA charges (0 open) → the charges signal becomes known; the snapshot is replaced, not appended.
    await mc.recordCharges(RERA, { openCount: 0, cin: "U45200MH1990PTC055555", checkedOn: "2026-11-18", sourceName: "MCA V3 portal", sourceUrl: null }, ADMIN);
    await mc.recordCharges(RERA, { openCount: 2, cin: "U45200MH1990PTC055555", checkedOn: "2026-11-18", sourceName: "MCA V3 portal", sourceUrl: null }, ADMIN);
    const charges = await db.query<{ status: string }>("SELECT pc.status FROM promoter_charges pc JOIN rera_registrations r ON r.developer_id = pc.developer_id WHERE r.rera_id = ?", [RERA]);
    expect(charges.map((c) => c.status)).toEqual(["open", "open"]);
    await mc.recomputeRisk(RERA);
    const after = (await latestRisk(RERA))!;
    expect(signal(after.report, "charges")!.known).toBe(true);
    expect(signal(after.report, "charges")!.risk).toBe(50);

    // A new finding starts pending; review is scoped to the registration.
    const fid = await mc.addFinding(RERA, { findingType: "court_case", nature: "allegation", severity: "high", adverse: true, title: "Suit alleging delayed possession", detail: null, sourceUrl: "https://bombayhighcourt.nic.in/", sourceName: "Bombay HC", foundOn: "2026-11-18" }, ADMIN);
    await expect(mc.reviewFinding("P51800046272", fid, "accepted", "", ADMIN)).rejects.toThrow(/another registration/);
    const team = await q.getProjectDossier(RERA, { team: true });
    const pub = await q.getProjectDossier(RERA, { team: false });
    const findingsOf = (d: typeof team) => (d!.modules.sourcesAudit.status === "ok" ? d!.modules.sourcesAudit.data.findings : []);
    expect(findingsOf(team).some((f) => f.id === fid)).toBe(true);
    expect(findingsOf(pub).some((f) => f.id === fid)).toBe(false);
    await mc.reviewFinding(RERA, fid, "accepted", "", ADMIN);
    expect(findingsOf(await q.getProjectDossier(RERA, { team: false })).some((f) => f.id === fid)).toBe(true);

    // Pending complaints never reach the public dossier; the team sees them with their status.
    await db.execute(
      `INSERT INTO litigation (rera_id, forum, case_no, parties, status, match_method, match_confidence, review_status, entry_kind, summary)
       VALUES (?, 'maharera_complaint', 'CC-IT-PENDING-1', 'A vs B', 'Hearing', 'rera_no', 1, 'pending', 'project_file', 'pending complaint')`, [RERA],
    );
    const pubC = (await q.getProjectDossier(RERA, { team: false }))!.modules.complaints;
    const teamC = (await q.getProjectDossier(RERA, { team: true }))!.modules.complaints;
    expect(pubC.status === "ok" && pubC.data.rows.some((r) => r.caseNo === "CC-IT-PENDING-1")).toBe(false);
    expect(pubC.status === "ok" && pubC.data.hiddenPending).toBe(true);
    expect(teamC.status === "ok" && teamC.data.rows.some((r) => r.caseNo === "CC-IT-PENDING-1")).toBe(true);

    const audits = await db.query<{ action: string }>("SELECT action FROM audit_log WHERE action IN ('dd.court_search','dd.mca_charges','dd.finding_add','dd.finding_accept') ORDER BY id");
    expect(audits.map((a) => a.action)).toEqual(["dd.court_search", "dd.mca_charges", "dd.mca_charges", "dd.finding_add", "dd.finding_accept"]);
  }, 120_000);
});
