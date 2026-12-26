/**
 * Admin record editor against a real, throwaway database: edits write audit / history / provenance, risk is recomputed,
 * and a later dd:merge (and a registry re-import) never overwrites an admin edit, never re-adds a removed row.
 * Runs only with PROJECT_EDIT_TEST_DATABASE_URL or TEST_DATABASE_URL (database name must end with _test; it is emptied and re-migrated), e.g.
 *   TEST_DATABASE_URL=postgres://vpapp:vpapp_local@127.0.0.1:5433/vpapp_test npx vitest run src/lib/project-edit
 */
import { resetTestDatabase } from "@/test/pg-test-db";
import type * as mysql from "@/lib/pg-compat";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const TEST_URL = process.env.PROJECT_EDIT_TEST_DATABASE_URL ?? process.env.TEST_DATABASE_URL;
const RERA = "P51800000373";
const HEADER =
  "rera_id,project_name,promoter_name,project_type,status,district,taluka,pincode,registration_date,original_completion,proposed_completion,total_units,as_of";
const CSV = [HEADER, `${RERA},SUDARSHAN LANDS END,JAGJIT ESTATE AND DEVLOPMENT CO PRIVATE LIMITED,Residential / Group Housing,completed,Mumbai Suburban,Borivali,400095,2017-07-15,2018-11-30,2019-11-30,74,2026-11-14`].join("\n");

const PAYLOAD = {
  file: "capture.png", viewId: "1309", image: { kind: "screenshot", width: 1463, height: 1500, tilesRead: 2 },
  basic: { _tile: 0, registrationNumber: RERA, registrationDate: "15/07/2017", projectStatus: "Completed", projectName: "Sudarshan Lands End",
    originalCompletion: "30/11/2018", revisedCompletion: "30/11/2019", planningAuthority: "Others", planningAuthorityFullName: "" },
  land: { _tile: 0, ctsSurveyNo: "1447,1459,1460", approvedLayoutAreaSqm: "1601.3", projectLandAreaSqm: "1601.3", permissibleBuiltupSqm: "4263.27", sanctionedBuiltupSqm: "4263.27", rgOpenSpaceSqm: "1319.52" },
  address: { _tile: 1, address: "1447,1459,1460", street: "Malwani", locality: "Malwani", state: "MAHARASHTRA", district: "Mumbai Suburban", taluka: "Borivali", village: "Borivali", pincode: "400095" },
  promoter: { _tile: 1, type: "Company", name: "Jagjit estate & Devlopment Co. Pvt. Ltd" },
  directors: { _tile: 1, rows: [{ name: "Amrik Singh Nagpal", designation: "Director" }] },
  landowners: { _tile: 1, typesChecked: ["Promoter"], rows: [] },
  investorOtherThanPromoter: { _tile: 2, answer: "No" },
  litigation: { _tile: 2, answer: "No", rows: [] },
  buildings: { _tile: 3, rows: [{ name: "SUDARSHAN LANDS END", wing: "NA", sanctionedFloors: "27" }], total: "1" },
  units: { _tile: 3, rows: [{ building: "SUDARSHAN LANDS END", apartmentType: "1BEDREFUGE", carpetAreaSqm: "49.1", count: "1" }, { building: "SUDARSHAN LANDS END", apartmentType: "2BEDGRANDE", carpetAreaSqm: "62.42", count: "16" }] },
  parking: { _tile: 3, buildings: [{ building: "SUDARSHAN LANDS END", rows: [{ type: "Open Space", twoWheeler: "0", fourWheeler: "0", total: "1", allotted2w: "0", allotted4w: "0" }] }] },
  financialEncumbrance: { _tile: 4, answer: "No", rows: [] },
  complaints: { _tile: 5, rows: [{ complaintNo: "CC006000000194819", date: "06/11/2020", complainant: "A Buyer", respondent: "Jagjit Estate & Devlopment Co Pvt Ltd", status: "Hearing Scheduled" }] },
  appeals: { _tile: 5, rows: [] },
  unreadable: [], otherObservations: [],
};

describe.skipIf(!TEST_URL)("admin record editor (integration)", () => {
  let db: typeof import("../db");
  let store: typeof import("./store");
  let merge: () => Promise<import("../dd/merge").MergeReport>;
  let projectId = 0;
  const ADMIN = 1;
  const t = () => ({ projectId, reraId: RERA });
  const meta = { sourceNote: "MahaRERA page re-checked 18/11/2026 (test)", verified: false };

  beforeAll(async () => {
    await resetTestDatabase(TEST_URL);
    process.env.DATABASE_URL = TEST_URL;
    process.env.AUTH_SECRET ??= "integration-test-secret-0123456789abcdef";
    const run = await import("../importer/run");
    const { importId } = await run.stageImport(Buffer.from(CSV), "fixture.csv", null);
    await run.publishImport(importId, null);
    db = await import("../db");
    store = await import("./store");
    await db.execute("INSERT INTO users (id, email, role) VALUES (1, 'editor@example.test', 'editor')");
    const [[p]] = await db.pool().query<mysql.RowDataPacket[]>("SELECT project_id FROM rera_registrations WHERE rera_id = ?", [RERA]);
    projectId = Number(p.project_id);
    // One captured MahaRERA page (L1) for the registration.
    const [f] = await db.pool().query<mysql.ResultSetHeader>(
      "INSERT INTO source_files (rel_path, ext, kind, bytes, sha256, status, related_rera_id, processed_at) VALUES ('capture.png', '.png', 'image', 1, REPEAT('c', 64), 'processed', ?, UTC_TIMESTAMP())", [RERA],
    );
    await db.pool().query(
      "INSERT INTO file_extractions (file_id, engine, engine_version, status, payload, payload_sha, registration_no) VALUES (?, 'claude-session', 'it', 'ok', ?, REPEAT('a', 64), ?)",
      [f.insertId, JSON.stringify(PAYLOAD), RERA],
    );
    const { consolidate } = await import("../dd/consolidate");
    const { mergeProject } = await import("../dd/merge");
    merge = async () => mergeProject((await consolidate({ reraId: RERA })).projects[0], { dryRun: false });
  }, 240_000);

  afterAll(async () => {
    await db?.pool().end();
  });

  const one = async <T = mysql.RowDataPacket>(sql: string, params: unknown[] = []) => (await db.query<T>(sql, params))[0];

  it("first merge fills the registration from the capture", async () => {
    const r = await merge();
    expect(r.changes.length).toBeGreaterThan(5);
    expect((await one("SELECT cts_survey_no FROM rera_project_details WHERE rera_id = ?", [RERA])).cts_survey_no).toBe("1447,1459,1460");
    expect((await db.query("SELECT id FROM rera_buildings WHERE rera_id = ?", [RERA])).length).toBe(1);
  });

  it("scalar edit: value, record_history, admin_edit provenance, audit row", async () => {
    const r = await store.saveGroup("land", t(), { cts_survey_no: "1447, 1459 (corrected)", land_area_sqm: 1601.3, approved_layout_area_sqm: 1601.3, permissible_builtup_sqm: 4263.27, sanctioned_builtup_sqm: 4263.27, rg_open_space_sqm: 1319.52, landowner_types: "Promoter", boundary_east: null, boundary_west: null, boundary_north: null, boundary_south: null, conveyance_legal_entity: null, conveyance_legal_society: null }, meta, ADMIN);
    expect(r.changes.map((c) => c.col)).toEqual(["cts_survey_no"]);
    expect((await one("SELECT cts_survey_no FROM rera_project_details WHERE rera_id = ?", [RERA])).cts_survey_no).toBe("1447, 1459 (corrected)");
    const h = await one("SELECT old_value, new_value, changed_by FROM record_history WHERE entity = 'rera_project_details' AND entity_id = ? AND field = 'cts_survey_no' ORDER BY id DESC LIMIT 1", [RERA]);
    expect(h).toMatchObject({ old_value: "1447,1459,1460", new_value: "1447, 1459 (corrected)", changed_by: ADMIN });
    const fp = await one("SELECT source_type, confidence, confidence_score, extraction_method, verified_by FROM field_provenance WHERE entity_type = 'rera_project_details' AND entity_id = ? AND field_name = 'cts_survey_no' AND is_current = 1", [RERA]);
    expect(fp).toMatchObject({ source_type: "admin_edit", confidence: "indicative", extraction_method: "manual", verified_by: ADMIN });
    expect(Number(fp.confidence_score)).toBe(0.8); // lower than the capture's 0.85: priority comes from source_type, not confidence
    const a = await one<{ actor_id: number; diff_json: string }>("SELECT actor_id, diff_json FROM audit_log WHERE action = 'project_edit.land' ORDER BY id DESC LIMIT 1");
    expect(a.actor_id).toBe(ADMIN);
    expect(JSON.parse(a.diff_json)).toMatchObject({ changes: [{ col: "cts_survey_no", before: "1447,1459,1460" }], sourceNote: meta.sourceNote });
    // Saving the same values again changes nothing.
    expect((await store.saveGroup("land", t(), { cts_survey_no: "1447, 1459 (corrected)" }, meta, ADMIN)).changes).toEqual([]);
  });

  it("rows: add, edit, remove (hard delete keeps the full row in the audit log; cases are soft-deleted)", async () => {
    const units = await db.query<{ id: number; apartment_type: string }>("SELECT id, apartment_type FROM rera_unit_types WHERE rera_id = ? ORDER BY id", [RERA]);
    const grande = units.find((u) => u.apartment_type === "2BEDGRANDE")!;
    const edited = await store.saveRow("unitTypes", t(), Number(grande.id), { apartment_type: "2BEDGRANDE", building_name: "SUDARSHAN LANDS END", carpet_area_sqm: 62.42, total_units: 18, booked_units: 4 }, meta, ADMIN);
    expect(edited.changes.map((c) => c.col).sort()).toEqual(["booked_units", "total_units"]);
    expect(await one("SELECT total_units, booked_units, available_units FROM rera_unit_types WHERE id = ?", [grande.id])).toMatchObject({ total_units: 18, booked_units: 4, available_units: 14 });

    const [b] = await db.query<{ id: number }>("SELECT id FROM rera_buildings WHERE rera_id = ?", [RERA]);
    await store.deleteRow("buildings", t(), Number(b.id), { ...meta, sourceNote: "Duplicate of tower A (test)" }, ADMIN);
    expect(await db.query("SELECT id FROM rera_buildings WHERE rera_id = ?", [RERA])).toEqual([]);
    const del = await one<{ diff_json: string }>("SELECT diff_json FROM audit_log WHERE action = 'project_edit.remove_buildings' ORDER BY id DESC LIMIT 1");
    expect(JSON.parse(del.diff_json).deleted).toMatchObject({ id: Number(b.id), building_name: "SUDARSHAN LANDS END", sanctioned_floors: 27 });

    const added = await store.saveRow("buildings", t(), null, { building_name: "Tower A", wing: null, sanctioned_floors: 30, habitable_floors: 29, residential_units: null, non_residential_units: null, total_units: 120, cc_issued_upto: null, oc_status: null }, meta, ADMIN);
    expect(added.id).toBeGreaterThan(0);

    const person = await store.saveRow("persons", t(), null, { name: "Asha Nagpal", designation: "Director", din: "01234567" }, meta, ADMIN);
    expect((await one("SELECT developer_id FROM rera_promoter_persons WHERE id = ?", [person.id])).developer_id).not.toBeNull();

    const [c] = await db.query<{ id: number; review_status: string }>("SELECT id, review_status FROM litigation WHERE rera_id = ?", [RERA]);
    expect(c.review_status).toBe("pending");
    await store.saveRow("litigation", t(), Number(c.id), { forum: "maharera_complaint", case_no: "CC006000000194819", case_type: "MahaRERA complaint", review_status: "pending", filing_date: "2020-11-06", order_date: null, next_date: null, status: "Disposed", parties: "A Buyer vs Jagjit", summary: "Against the promoter.", source_url: null }, meta, ADMIN);
    await store.deleteRow("litigation", t(), Number(c.id), { ...meta, sourceNote: "Not this project (test)" }, ADMIN);
    expect(await one("SELECT review_status, status, match_method, reviewed_by FROM litigation WHERE id = ?", [c.id])).toMatchObject({ review_status: "rejected", status: "Disposed", match_method: "manual", reviewed_by: ADMIN });

    // Rows outside the registration are refused.
    await expect(store.saveRow("buildings", t(), 999_999, { building_name: "X" }, meta, ADMIN)).rejects.toThrow(/does not belong/);
    await expect(store.saveGroup("land", { projectId: projectId + 1000, reraId: RERA }, { cts_survey_no: "x" }, meta, ADMIN)).rejects.toThrow(/not part of the project/);
  });

  it("a later dd:merge keeps every admin edit and does not re-add removed rows", async () => {
    const r = await merge();
    expect((await one("SELECT cts_survey_no FROM rera_project_details WHERE rera_id = ?", [RERA])).cts_survey_no).toBe("1447, 1459 (corrected)");
    expect((await db.query<{ building_name: string }>("SELECT building_name FROM rera_buildings WHERE rera_id = ?", [RERA])).map((x) => x.building_name)).toEqual(["Tower A"]);
    expect((await one("SELECT total_units FROM rera_unit_types WHERE rera_id = ? AND apartment_type = '2BEDGRANDE'", [RERA])).total_units).toBe(18);
    expect((await db.query("SELECT id FROM litigation WHERE rera_id = ?", [RERA])).length).toBe(1); // the removed complaint is not re-inserted
    expect(r.skipped).toEqual(expect.arrayContaining([
      { field: "rera_project_details.cts_survey_no", reason: "admin edit kept" },
      { field: "rera_buildings", reason: "admin edit kept" },
      { field: "rera_unit_types", reason: "admin edit kept" },
      { field: "litigation", reason: "admin edit kept" },
    ]));
    expect(r.changes.filter((c) => ["rera_buildings", "rera_unit_types", "litigation", "rera_promoter_persons"].includes(c.table))).toEqual([]);
  });

  it("registration edits update the project and survive a registry re-import; risk is recomputed", async () => {
    await store.saveGroup("registration", t(), {
      registered_name: "SUDARSHAN LANDS END", promoter_name_raw: "JAGJIT ESTATE AND DEVLOPMENT CO PRIVATE LIMITED", status: "ongoing_extended", project_type: "residential",
      project_type_raw: "Residential / Group Housing", registration_date: "2017-07-15", original_completion: "2018-11-30", proposed_completion: "2027-03-31", total_units: 80, pincode: "400095",
    }, meta, ADMIN);
    expect(await one("SELECT derived_status, DATE_FORMAT(latest_completion, '%Y-%m-%d') lc, total_units FROM projects WHERE id = ?", [projectId])).toMatchObject({ derived_status: "ongoing_extended", lc: "2027-03-31", total_units: 80 });

    const before = (await db.query("SELECT id FROM risk_assessments WHERE rera_id = ?", [RERA])).length;
    const risk = await store.recomputeRiskAfterEdit([RERA]);
    expect(risk.failed).toEqual([]);
    expect((await db.query("SELECT id FROM risk_assessments WHERE rera_id = ?", [RERA])).length).toBe(before + 1);

    const run = await import("../importer/run");
    const { importId } = await run.stageImport(Buffer.from(CSV.replace("2026-11-14", "2026-11-20")), "fixture-2.csv", null);
    await run.publishImport(importId, null);
    expect(await one("SELECT status, total_units, DATE_FORMAT(proposed_completion, '%Y-%m-%d') pc FROM rera_registrations WHERE rera_id = ?", [RERA])).toMatchObject({ status: "ongoing_extended", total_units: 80, pc: "2027-03-31" });
    expect((await one("SELECT derived_status FROM projects WHERE id = ?", [projectId])).derived_status).toBe("ongoing_extended");
    const conflict = await one("SELECT resolution, value_b FROM conflict_log WHERE entity = 'rera_registrations' AND entity_id = ? AND field = 'status' ORDER BY id DESC LIMIT 1", [RERA]);
    expect(conflict).toMatchObject({ resolution: "manual", value_b: "completed" });
  });

  it("review status: findings and cases can be changed; L1 tables are untouched", async () => {
    const [f] = await db.query<{ id: number }>("SELECT id FROM research_findings WHERE rera_id = ? LIMIT 1", [RERA]);
    if (f) {
      await store.setReviewStatus("finding", t(), Number(f.id), "accepted", meta, ADMIN);
      expect((await one("SELECT review_status FROM research_findings WHERE id = ?", [f.id])).review_status).toBe("accepted");
    }
    const [c] = await db.query<{ id: number }>("SELECT id FROM litigation WHERE rera_id = ?", [RERA]);
    await store.setReviewStatus("litigation", t(), Number(c.id), "pending", meta, ADMIN);
    expect((await one("SELECT review_status FROM litigation WHERE id = ?", [c.id])).review_status).toBe("pending");
    const l1 = await one<{ n: number }>("SELECT COUNT(*) n FROM record_history WHERE entity IN ('source_files','file_extractions','extracted_fields')");
    expect(Number(l1.n)).toBe(0);
    expect((await one("SELECT payload FROM file_extractions WHERE registration_no = ?", [RERA])).payload).toBe(JSON.stringify(PAYLOAD));
  });
});
