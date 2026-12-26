/**
 * Assistant tool layer against a real test database (no Anthropic API calls).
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

describe.skipIf(!TEST_URL)("assistant tools (integration)", () => {
  let tools: typeof import("./assistant");

  beforeAll(async () => {
    await resetTestDatabase(TEST_URL);
    process.env.DATABASE_URL = TEST_URL;
    process.env.AUTH_SECRET ??= "integration-test-secret-0123456789abcdef";
    process.env.ANTHROPIC_API_KEY = "";
    const run = await import("./importer/run");
    const { importId } = await run.stageImport(Buffer.from([HEADER, ...ROWS].join("\n")), "fixture.csv", null);
    await run.publishImport(importId, null);
    // An enquiry with personal data that must never reach the model.
    const { execute } = await import("./db");
    await execute("INSERT INTO enquiries (name, phone, consent) VALUES ('Private Person', '+919800000000', 1)");
    tools = await import("./assistant");
  }, 120_000);

  afterAll(async () => {
    const { pool } = await import("./db");
    await pool().end();
  });

  it("is reported as not configured without an API key", async () => {
    expect(tools.assistantConfigured()).toBe(false);
    const r = await tools.ask([], "hello");
    expect(r).toMatchObject({ ok: false, status: 503 });
  });

  it("search_projects returns published registry data with slugs", async () => {
    const out = await tools._runToolForTests("search_projects", {
      text: null, district: "thane", taluka: null, navi_mumbai_only: false, statuses: ["active"], project_types: [],
      completion_from_year: null, completion_to_year: null, min_units: null, sort: "relevance", limit: 5,
    });
    const data = JSON.parse(out.content);
    expect(data.total_matches).toBe(1);
    expect(data.items[0]).toMatchObject({ slug: "aditya-heights-p51700078831", location: "pending", price_from: "Unavailable" });
    expect(out.slugs).toEqual(["aditya-heights-p51700078831"]);
  });

  it("Navi Mumbai filter uses the pincode rule", async () => {
    const out = await tools._runToolForTests("search_projects", {
      text: null, district: null, taluka: null, navi_mumbai_only: true, statuses: ["active"], project_types: [],
      completion_from_year: null, completion_to_year: null, min_units: null, sort: "relevance", limit: 5,
    });
    expect(JSON.parse(out.content).items.map((i: { slug: string }) => i.slug)).toEqual(["plot-no-1-sector-39-taloja-p52000045446"]);
  });

  it("get_project reports unavailable values instead of inventing them", async () => {
    const out = await tools._runToolForTests("get_project", { slug: "72-west-p51800028086" });
    const d = JSON.parse(out.content);
    expect(d).toMatchObject({ price: "Unavailable", address: "Locked", location: "pending (no verified coordinates)", current_completion: "Feb 2027", original_completion: "Jun 2026" });
    expect(d.registry_snapshot).toBe("2026-11-14");
  });

  it("no tool output ever contains enquiry personal data", async () => {
    const calls: Array<[string, Record<string, unknown>]> = [
      ["search_projects", { text: "Private", district: null, taluka: null, navi_mumbai_only: false, statuses: ["active", "completed", "inactive"], project_types: [], completion_from_year: null, completion_to_year: null, min_units: null, sort: "relevance", limit: 10 }],
      ["find_developer", { name_or_slug: "Private" }],
      ["list_areas", {}],
      ["area_stats", { district: "thane", taluka: null }],
    ];
    for (const [name, input] of calls) {
      const out = await tools._runToolForTests(name, input);
      expect(out.content).not.toContain("Private Person");
      expect(out.content).not.toContain("9800000000");
    }
  });
});
