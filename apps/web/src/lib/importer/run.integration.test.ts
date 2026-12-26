/**
 * Integration test for staging/publishing against a real PostgreSQL test database.
 * Runs only when TEST_DATABASE_URL is set (it MUST point at a disposable test database;
 * all tables in it are recreated). Example:
 *   TEST_DATABASE_URL=postgres://vpapp:vpapp_local@127.0.0.1:5433/vpapp_test npm test
 */
import { createConnection, type Connection, type RowDataPacket } from "@/lib/pg-compat";
import { resetTestDatabase } from "@/test/pg-test-db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const TEST_URL = process.env.TEST_DATABASE_URL;
const HEADER =
  "rera_id,project_name,promoter_name,project_type,status,district,taluka,pincode,registration_date,original_completion,proposed_completion,total_units,as_of";
// Real rows from the AskRera CSV (as_of 2026-11-14), copied verbatim; the last one is out of MMR scope.
const ROWS = [
  "P51800028086,72 WEST,SHETH DEVELOPERS PRIVATE LIMITED,Residential / Group Housing,ongoing_extended,Mumbai Suburban,Andheri,400053,2021-01-31,2026-06-30,2027-02-28,101,2026-11-14",
  "P52000045446,Plot No.-1 Sector -39 Taloja,CITY AND INDUSTRIAL DEVELOPMENT CORPORATION OF MAHARASHTRA LIMITED,Others,ongoing_extended,Raigarh,Panvel,410208,2022-05-18,2025-12-31,2027-12-31,7509,2026-11-14",
  "P99000025027,A1 COMPLEX,ABDULSAMAD MOHAMMED SITPURA,Commercial,lapsed,Palghar,Vasai,401208,2020-03-18,2024-03-30,2024-03-30,,2026-11-14",
  "PR1240002501057,ADITYA RESIDENCY,SPECIAL DEVELOPERS,Residential / Group Housing,ongoing,Palghar,Palghar,401102,2025-10-01,2029-05-30,2029-05-30,63,2026-11-14",
  "P51700048244,ADITYA HEIGHTS,RATNAKAR DHARMA PATIL,Others,completed,Thane,Kalyan,421605,2022-12-19,2025-06-30,2025-06-30,,2026-11-14",
  "P51700078831,ADITYA HEIGHTS,ASHAPURA DEVELOPERS,Residential / Group Housing,ongoing,Thane,Kalyan,421201,2025-01-13,2026-12-31,2027-04-30,24,2026-11-14",
  "P49700011929,BHANUDHAN PLAZA,SHAH ENTERPRISES,Others,lapsed,Nandurbar,Nandurbar,425412,2017-09-01,2023-12-30,2023-12-30,57,2026-11-14",
];
const csv = (rows: string[]) => Buffer.from([HEADER, ...rows].join("\n"), "utf8");

describe.skipIf(!TEST_URL)("importer (integration)", () => {
  let conn: Connection;
  let run: typeof import("./run");

  beforeAll(async () => {
    await resetTestDatabase(TEST_URL);
    process.env.DATABASE_URL = TEST_URL;
    process.env.AUTH_SECRET ??= "integration-test-secret-0123456789abcdef";
    run = await import("./run");
    conn = await createConnection(TEST_URL!);
  }, 120_000);

  afterAll(async () => {
    await conn?.end();
    const { pool } = await import("../db");
    await pool().end();
  });

  it("stages without touching live tables, then publishes", async () => {
    const { importId, stats } = await run.stageImport(csv(ROWS), "fixture.csv", null);
    expect(stats).toMatchObject({ totalRows: 7, inScope: 6, outOfScope: 1, newRegistrations: 6, invalidRows: 0 });
    const [[before]] = await conn.query<RowDataPacket[]>("SELECT COUNT(*) n FROM rera_registrations");
    expect(Number(before.n)).toBe(0);

    const res = await run.publishImport(importId, null);
    expect(res).toMatchObject({ registrationsInserted: 6, projectsCreated: 6, developersCreated: 6 });

    const [rows] = await conn.query<RowDataPacket[]>(
      `SELECT r.rera_id, r.project_id, p.slug, p.derived_status, p.location_status, p.lat, t.name taluka, d.name district
         FROM rera_registrations r JOIN projects p ON p.id = r.project_id
         LEFT JOIN geo_areas t ON t.id = r.taluka_id LEFT JOIN geo_areas d ON d.id = r.district_id ORDER BY r.rera_id`,
    );
    expect(rows).toHaveLength(6);
    for (const r of rows) {
      expect(r.location_status).toBe("pending"); // never invents coordinates
      expect(r.lat).toBeNull();
    }
    const taloja = rows.find((r) => r.rera_id === "P52000045446")!;
    expect(taloja).toMatchObject({ taluka: "Panvel", district: "Raigad", slug: "plot-no-1-sector-39-taloja-p52000045446" });
    const [[pin]] = await conn.query<RowDataPacket[]>(
      "SELECT z.slug FROM pincodes p JOIN geo_areas z ON z.id = p.market_zone_id WHERE p.pincode = '410208'",
    );
    expect(pin.slug).toBe("navi-mumbai");
    const [[flags]] = await conn.query<RowDataPacket[]>("SELECT qa_flags FROM rera_registrations WHERE rera_id = 'P52000045446'");
    expect(flags.qa_flags).toContain("very_large_unit_count");
    expect(flags.qa_flags).toContain("placeholder_like_name");
  });

  it("re-import records changes in history and never deletes missing registrations", async () => {
    // Simulated next snapshot: one status change, one registration absent.
    const next = ROWS.filter((r) => !r.startsWith("P99000025027")).map((r) =>
      r.startsWith("P51700078831") ? r.replace(",ongoing,Thane", ",ongoing_extended,Thane") : r,
    );
    const { importId, stats } = await run.stageImport(csv(next), "fixture-next.csv", null);
    expect(stats).toMatchObject({ newRegistrations: 0, changedRegistrations: 1, unchangedRegistrations: 4, missingFromSnapshot: 1 });
    expect(stats.changesByField).toEqual({ status: 1 });

    const res = await run.publishImport(importId, null);
    expect(res).toMatchObject({ registrationsUpdated: 1, historyRows: 1, flaggedMissingFromSnapshot: 1, projectsCreated: 0 });

    const [hist] = await conn.query<RowDataPacket[]>("SELECT rera_id, field, old_value, new_value FROM registration_status_history");
    expect(hist).toEqual([{ rera_id: "P51700078831", field: "status", old_value: "ongoing", new_value: "ongoing_extended" }]);
    const [[kept]] = await conn.query<RowDataPacket[]>("SELECT qa_flags FROM rera_registrations WHERE rera_id = 'P99000025027'");
    expect(kept.qa_flags).toContain("missing_from_snapshot");
    const [[p]] = await conn.query<RowDataPacket[]>(
      "SELECT p.derived_status FROM projects p WHERE p.seed_rera_id = 'P51700078831'",
    );
    expect(p.derived_status).toBe("ongoing_extended");
  });

  it("refuses to publish the same staged import twice", async () => {
    const [[last]] = await conn.query<RowDataPacket[]>("SELECT MAX(id) id FROM imports");
    await expect(run.publishImport(Number(last.id), null)).rejects.toThrow(/expected 'dry_run'/);
  });
});
