/**
 * RERA profile capture (Agents A/B) against a real test database.
 * Runs only with RERA_TEST_DATABASE_URL or TEST_DATABASE_URL (database name must end with _test; it is dropped and recreated), e.g.
 *   RERA_TEST_DATABASE_URL=postgres://vpapp:vpapp_local@127.0.0.1:5433/vpapp_rera_test npx vitest run src/lib/rera-profile
 */
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { RowDataPacket } from "@/lib/pg-compat";
import { resetTestDatabase } from "@/test/pg-test-db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const TEST_URL = process.env.RERA_TEST_DATABASE_URL ?? process.env.TEST_DATABASE_URL;
const HEADER =
  "rera_id,project_name,promoter_name,project_type,status,district,taluka,pincode,registration_date,original_completion,proposed_completion,total_units,as_of";
// Registry rows as in the AskRera CSV (as_of 2026-11-14).
const ROWS = [
  "P51800046272,SUSHANKU AVENUE 36,SUSHANKU REALTY PRIVATE LIMITED,Residential / Group Housing,ongoing_extended,Mumbai Suburban,Andheri,400104,2022-06-20,2025-12-31,2026-11-30,277,2026-11-14",
  "P51800028086,72 WEST,SHETH DEVELOPERS PRIVATE LIMITED,Residential / Group Housing,ongoing_extended,Mumbai Suburban,Andheri,400053,2021-01-31,2026-06-30,2027-02-28,101,2026-11-14",
];

/** Minimal valid single-page PDF; each string is one text line. No lines → a page with no text layer. */
function makePdf(lines: string[]): Buffer {
  const esc = (s: string) => s.replace(/[\\()]/g, (m) => `\\${m}`);
  const content = lines.length ? `BT /F1 11 Tf 14 TL 40 760 Td ${lines.map((l) => `(${esc(l)}) Tj T*`).join(" ")} ET` : "0 0 m 100 100 l S";
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${Buffer.byteLength(content, "latin1")} >>\nstream\n${content}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(Buffer.byteLength(out, "latin1"));
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out, "latin1");
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

describe.skipIf(!TEST_URL)("rera-profile core + documents (integration)", () => {
  let db: typeof import("../db");
  let core: typeof import("./core");
  let docs: typeof import("./documents");
  const cwd = process.cwd();
  let tmp = "";

  beforeAll(async () => {
    await resetTestDatabase(TEST_URL);
    process.env.DATABASE_URL = TEST_URL;
    process.env.AUTH_SECRET ??= "integration-test-secret-0123456789abcdef";
    delete process.env.S3_ENDPOINT; // local storage → keep uploads in a temp dir
    const run = await import("../importer/run");
    const { importId } = await run.stageImport(Buffer.from([HEADER, ...ROWS].join("\n")), "fixture.csv", null);
    await run.publishImport(importId, null);
    db = await import("../db");
    core = await import("./core");
    docs = await import("./documents");
    tmp = mkdtempSync(path.join(os.tmpdir(), "rera-docs-"));
    process.chdir(tmp);
  }, 180_000);

  afterAll(async () => {
    process.chdir(cwd);
    if (tmp) rmSync(tmp, { recursive: true, force: true });
    await db?.pool().end();
  });

  it("seeds the P51800046272 reference with exactly the spec's values", async () => {
    const { seedPilotReference } = await import("./reference");
    const r = await seedPilotReference();
    expect(r.details.conflicts).toBe(0); // registry dates agree with the reference
    expect(r.promoter.linked).toBe(true);

    // Spec "Reference check for P51800046272" (literal values, not the seed constants).
    const [d] = await db.query<Record<string, unknown>>("SELECT * FROM rera_project_details WHERE rera_id = 'P51800046272'");
    expect(Number(d.land_area_sqm)).toBe(1487.32);
    expect(Number(d.sanctioned_builtup_sqm)).toBe(12669.55);
    expect(d.cts_survey_no).toBe("268A/1");
    expect(Number(d.latitude)).toBe(19.1602527);
    expect(Number(d.longitude)).toBe(72.8400458);
    expect(Number(d.litigation_declared)).toBe(0);
    expect(Number(d.has_financial_encumbrance)).toBe(1);
    expect(d.original_completion).toBe("2025-12-31");
    expect(d.revised_completion).toBe("2026-11-30");
    expect(d.extension_count).toBeNull(); // not stated → not invented

    const b = await db.query<Record<string, unknown>>("SELECT * FROM rera_buildings WHERE rera_id = 'P51800046272'");
    expect(b).toHaveLength(1);
    expect(b[0]).toMatchObject({ building_name: "Building 1 (name not captured)", sanctioned_floors: 23, habitable_floors: 22, residential_units: 273, non_residential_units: 4, total_units: 277, cc_issued_upto: "22nd floor" });
    const pk = await db.query<Record<string, unknown>>("SELECT * FROM rera_parking WHERE rera_id = 'P51800046272'");
    expect(pk).toHaveLength(1);
    expect(pk[0]).toMatchObject({ four_wheeler: 51, total: 204 });
    expect(String(pk[0].parking_type)).toMatch(/closed\s*\/\s*covered/i);
    expect(await db.query("SELECT 1 FROM rera_unit_types WHERE rera_id = 'P51800046272'")).toHaveLength(0);

    const [pp] = await db.query<{ legal_name: string; role: string }>(
      "SELECT d.legal_name, pp.role FROM promoter_projects pp JOIN developers d ON d.id = pp.developer_id WHERE pp.rera_id = 'P51800046272'",
    );
    expect(pp).toEqual({ legal_name: "SUSHANKU REALTY PRIVATE LIMITED", role: "promoter" });
    const [doc] = await db.query<Record<string, unknown>>("SELECT doc_category, uploaded_on, fetch_status, sha256 FROM rera_documents WHERE rera_id = 'P51800046272'");
    expect(doc).toMatchObject({ doc_category: "encumbrance", uploaded_on: "2025-10-17", fetch_status: "indexed", sha256: null });

    // Provenance
    const prov = await db.query<{ source_name: string; extraction_method: string; confidence_score: string; n: number }>(
      `SELECT source_name, extraction_method, confidence_score, COUNT(*) n FROM field_provenance
        WHERE is_current = 1 AND (entity_id = 'P51800046272' OR entity_id LIKE 'P51800046272:%') GROUP BY 1, 2, 3`,
    );
    expect(prov).toHaveLength(1);
    expect(prov[0].source_name).toBe("Owner-supplied reference (MahaRERA page values, prompt/rera_enrichment_multi_agent_prompt.md)");
    expect(prov[0].extraction_method).toBe("manual");
    expect(Number(prov[0].confidence_score)).toBe(0.95);
    expect(Number(prov[0].n)).toBeGreaterThanOrEqual(9 + 7 + 3);

    // Location → review queue only.
    const [lc] = await db.query<{ lat: string; lng: string; method: string; score: string; status: string; source_ref: string }>(
      `SELECT c.lat, c.lng, c.method, c.score, c.status, c.source_ref FROM location_candidates c
         JOIN rera_registrations r ON r.project_id = c.project_id WHERE r.rera_id = 'P51800046272'`,
    );
    expect(lc).toMatchObject({ method: "admin", status: "pending", source_ref: "MahaRERA page (owner-supplied reference)" });
    expect(Number(lc.score)).toBe(0.95);
    expect(Number(lc.lat)).toBeCloseTo(19.160253, 6);
    expect(Number(lc.lng)).toBeCloseTo(72.840046, 6);
    const [proj] = await db.query<{ lat: string | null; location_status: string }>(
      "SELECT p.lat, p.location_status FROM projects p JOIN rera_registrations r ON r.project_id = p.id WHERE r.rera_id = 'P51800046272'",
    );
    expect(proj).toEqual({ lat: null, location_status: "pending" });

    // Idempotent: a second run changes nothing.
    const [[h1]] = await db.pool().query<RowDataPacket[]>("SELECT COUNT(*) n FROM record_history");
    const again = await seedPilotReference();
    expect(again.details.updated + again.buildings.inserted + again.buildings.updated + again.parking.inserted + again.parking.updated).toBe(0);
    expect(again.document.created).toBe(false);
    const [[h2]] = await db.pool().query<RowDataPacket[]>("SELECT COUNT(*) n FROM record_history");
    expect(Number(h2.n)).toBe(Number(h1.n));
  });

  const meta = { sourceNote: "MahaRERA page viewed 17/11/2026 (test)", sourceUrl: "https://maharerait.maharashtra.gov.in/", userId: null };

  it("MahaRERA wins: overrides another source's value, logs the conflict and keeps history", async () => {
    const rera = "P51800028086";
    await core.upsertDetails(rera, { planning_authority: "MCGM" }, meta);
    // Simulate a value that came from another source (e.g. a developer website fact).
    await db.execute("UPDATE rera_project_details SET planning_authority = 'Brihanmumbai Municipal Corp' WHERE rera_id = ?", [rera]);
    await db.execute(
      `UPDATE field_provenance SET source_id = (SELECT id FROM sources WHERE code = 'developer_site'), source_name = 'Developer website'
        WHERE entity_type = 'rera_project_details' AND entity_id = ? AND field_name = 'planning_authority' AND is_current = 1`, [rera],
    );
    const r = await core.upsertDetails(rera, { planning_authority: "Municipal Corporation of Greater Mumbai" }, meta);
    expect(r.updated).toBe(1);
    expect(r.conflicts).toBe(1);
    const [c] = await db.query<Record<string, unknown>>("SELECT * FROM conflict_log WHERE entity_id = ? AND field = 'planning_authority'", [rera]);
    expect(c).toMatchObject({ value_a: "Municipal Corporation of Greater Mumbai", source_a: "MahaRERA project page", value_b: "Brihanmumbai Municipal Corp", source_b: "Developer website", resolution: "maharera_wins" });
    const [h] = await db.query<Record<string, unknown>>(
      "SELECT old_value, new_value FROM record_history WHERE entity_id = ? AND field = 'planning_authority' ORDER BY id DESC LIMIT 1", [rera],
    );
    expect(h).toEqual({ old_value: "Brihanmumbai Municipal Corp", new_value: "Municipal Corporation of Greater Mumbai" });
    const [a] = await db.query<{ n: number }>("SELECT COUNT(*) n FROM audit_log WHERE action = 'rera.capture_details' AND entity_id = ?", [rera]);
    expect(Number(a.n)).toBe(2);
  });

  it("logs a conflict with the registry snapshot (MahaRERA wins) for dates and unit totals", async () => {
    const rera = "P51800028086";
    const r = await core.upsertDetails(rera, { original_completion: "2026-06-30", revised_completion: "2027-06-30" }, meta);
    expect(r.conflicts).toBe(1);
    const b = await core.upsertBuildings(rera, [{ building_name: "Wing A", total_units: 60 }, { building_name: "Wing B", total_units: 45 }], meta);
    expect(b.inserted).toBe(2);
    expect(b.warnings.join(" ")).toMatch(/registry snapshot total units \(101\)/);
    const conflicts = await db.query<{ field: string; value_a: string; value_b: string }>(
      "SELECT field, value_a, value_b FROM conflict_log WHERE entity = 'rera_registration' AND entity_id = ? ORDER BY id", [rera],
    );
    expect(conflicts).toEqual([
      { field: "proposed_completion", value_a: "2027-06-30", value_b: "2027-02-28" },
      { field: "total_units", value_a: "105", value_b: "101" },
    ]);
    // The registry snapshot itself is not edited.
    const [reg] = await db.query<{ total_units: number }>("SELECT total_units FROM rera_registrations WHERE rera_id = ?", [rera]);
    expect(Number(reg.total_units)).toBe(101);
  });

  it("rejects invalid captures", async () => {
    const rera = "P51800028086";
    await expect(core.upsertDetails(rera, { revised_completion: "2026-01-31" }, meta)).rejects.toThrow(/before the original/);
    await expect(core.upsertDetails(rera, { latitude: 28.6, longitude: 77.2 }, meta)).rejects.toThrow(/outside Maharashtra/);
    await expect(core.upsertUnitTypes(rera, [{ apartment_type: "2 BHK", total_units: 5, booked_units: 6 }], meta)).rejects.toThrow(/exceed total/);
    await expect(core.upsertDetails(rera, { village: "Andheri" }, { ...meta, sourceNote: "" })).rejects.toThrow(/source note/);
    await expect(core.upsertDetails("P59999999999", { village: "X" }, meta)).rejects.toThrow(/not in the registry/);
  });

  it("unit types: sq ft is generated, rows can be removed (with history), carpet warnings are returned", async () => {
    const rera = "P51800028086";
    const r1 = await core.upsertUnitTypes(rera, [
      { building_name: "Wing A", apartment_type: "2 BHK", carpet_area_sqm: 55.5, total_units: 40, booked_units: 30 },
      { building_name: "Wing A", apartment_type: "1 BHK", carpet_area_sqm: 600, total_units: 20, booked_units: 2 },
    ], meta);
    expect(r1.inserted).toBe(2);
    expect(r1.warnings.join(" ")).toMatch(/outside the usual 10–500 sq m/);
    const rows = await db.query<{ id: number; apartment_type: string; carpet_area_sqft: string; available_units: number }>(
      "SELECT id, apartment_type, carpet_area_sqft, available_units FROM rera_unit_types WHERE rera_id = ? ORDER BY id", [rera],
    );
    expect(Number(rows[0].carpet_area_sqft)).toBe(597.4);
    expect(Number(rows[0].available_units)).toBe(10);
    const r2 = await core.upsertUnitTypes(rera, [{ id: Number(rows[0].id), building_name: "Wing A", apartment_type: "2 BHK", carpet_area_sqm: 55.5, total_units: 40, booked_units: 32 }], meta);
    expect(r2).toMatchObject({ updated: 1, deleted: 1 });
    const [del] = await db.query<{ old_value: string }>("SELECT old_value FROM record_history WHERE entity = 'rera_unit_types' AND field = '_row'");
    expect(del.old_value).toContain("1 BHK");
    const [bk] = await db.query<{ old_value: string; new_value: string }>("SELECT old_value, new_value FROM record_history WHERE entity = 'rera_unit_types' AND field = 'booked_units'");
    expect(bk).toEqual({ old_value: "30", new_value: "32" });
  });

  it("documents: PDF check, text extraction, QPR parse, sha dedupe, OCR-needed and plan assets", async () => {
    const rera = "P51800046272";
    const base = { sourceNote: "Downloaded from the MahaRERA page documents tab (test)", sourceUrl: null, userId: null };
    await expect(docs.uploadDocument(rera, Buffer.from("not a pdf"), { ...base, category: "qpr", docName: "QPR", uploadedOn: null })).rejects.toThrow(/Only PDF/);

    const qprPdf = makePdf([
      "QUARTERLY PROGRESS REPORT",
      "Quarter ending : 30/09/2025",
      "Number of apartments booked/sold : 148",
      "Percentage of completion of the project : 62.5 %",
      "Amount utilised from the designated account (Rs.) : 45,60,00,000",
    ]);
    const u = await docs.uploadDocument(rera, qprPdf, { ...base, category: "qpr", docName: "QPR Sep 2025", uploadedOn: "2025-10-15" });
    expect(u).toMatchObject({ duplicate: false, textMethod: "pdf_text", ocrStatus: "not_needed", qprSaved: "2025-Q3", pageCount: 1 });
    const [q] = await db.query<Record<string, unknown>>("SELECT quarter, construction_pct, units_booked, funds_utilised, source_doc_id FROM qpr WHERE rera_id = ?", [rera]);
    expect(q).toMatchObject({ quarter: "2025-Q3", units_booked: 148, source_doc_id: u.id });
    expect(Number(q.construction_pct)).toBe(62.5);
    expect(Number(q.funds_utilised)).toBe(456_000_000);
    const [qp] = await db.query<{ extraction_method: string }>("SELECT extraction_method FROM field_provenance WHERE entity_type = 'qpr' AND field_name = 'units_booked' AND is_current = 1");
    expect(qp.extraction_method).toBe("pdf_text");
    const [stored] = await db.query<{ stored_path: string; text_method: string; fetch_status: string }>("SELECT stored_path, text_method, fetch_status FROM rera_documents WHERE id = ?", [u.id]);
    expect(stored.stored_path).toMatch(/^raw\/maharera_documents\/P51800046272\/\d{8}T\d{6}IST_[0-9a-f]{16}\.pdf$/);
    expect(stored).toMatchObject({ text_method: "pdf_text", fetch_status: "parsed" });
    const [ev] = await db.query<{ n: number }>("SELECT COUNT(*) n FROM raw_evidence WHERE entity_id = ? AND source = 'maharera_documents'", [rera]);
    expect(Number(ev.n)).toBe(1);

    const dup = await docs.uploadDocument(rera, qprPdf, { ...base, category: "qpr", docName: "QPR again", uploadedOn: null });
    expect(dup).toMatchObject({ duplicate: true, id: u.id });

    const scanned = await docs.uploadDocument(rera, makePdf([]), { ...base, category: "cc", docName: "CC scan", uploadedOn: "2024-01-10" });
    expect(scanned).toMatchObject({ textMethod: "none", ocrStatus: "needed" });

    const plan = await docs.uploadDocument(rera, makePdf(["SANCTIONED LAYOUT PLAN", "Sheet 1 of 1, scale 1:500, CTS 268A/1"]), { ...base, category: "layout_plan", docName: "Layout plan", uploadedOn: "2023-03-01" });
    expect(plan.mediaAssetId).toBeTruthy();
    const [ma] = await db.query<Record<string, unknown>>("SELECT kind, asset_type, rights, display_approved, is_public FROM media_assets WHERE id = ?", [plan.mediaAssetId]);
    expect(ma).toMatchObject({ kind: "brochure_pdf", asset_type: "layout_plan", rights: "official_regulatory", display_approved: 0, is_public: 0 });

    // Uploading the file for an index-only row fills that row instead of adding a new one.
    const enc = await docs.uploadDocument(rera, makePdf(["Deed of mortgage (synthetic test text)", "Secured loan sanctioned"]), { ...base, category: "encumbrance", docName: "Secured loan document", uploadedOn: "2025-10-17" });
    const encRows = await db.query<{ id: number; sha256: string | null }>("SELECT id, sha256 FROM rera_documents WHERE rera_id = ? AND doc_category = 'encumbrance'", [rera]);
    expect(encRows).toHaveLength(1);
    expect(Number(encRows[0].id)).toBe(enc.id);
    expect(encRows[0].sha256).toMatch(/^[0-9a-f]{64}$/);
  });
});
