/**
 * Area-first explore list (Malad, Kandivali, Goregaon, Jogeshwari, Andheri, Borivali, then the rest), the one-line
 * address on cards, and bbox-limited map points, against a real test database.
 * Runs only with TEST_DATABASE_URL (database name must end with _test; it is recreated).
 */
import { resetTestDatabase } from "@/test/pg-test-db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const TEST_URL = process.env.TEST_DATABASE_URL;
const HEADER =
  "rera_id,project_name,promoter_name,project_type,status,district,taluka,pincode,registration_date,original_completion,proposed_completion,total_units,as_of";

// name -> expected area rank (99 = elsewhere)
const AREA: Array<[string, string, string, string, number]> = [
  // [rera, name, taluka, pincode, rank]
  ["P51800090001", "ALPHA BORIVALI", "Borivali", "400092", 6],
  ["P51800090002", "BETA ANDHERI", "Andheri", "400053", 5],
  ["P51800090003", "GAMMA JOGESHWARI", "Andheri", "400102", 4],
  ["P51800090004", "DELTA GOREGAON", "Borivali", "400104", 3],
  ["P51800090005", "EPSILON KANDIVALI", "Borivali", "400067", 2],
  ["P51800090006", "ZETA MALAD", "Borivali", "400064", 1],
  // Kandivali only by name (Thane pincode).
  ["P51700090007", "Building on CTS 283 of Kandivali West", "Thane", "400601", 2],
  // Malad only by the MahaRERA address (rera_project_details row added below; Thane pincode).
  ["P51700090008", "OMEGA TOWERS", "Thane", "400601", 1],
];
const OTHERS = Array.from({ length: 26 }, (_, i) => [`P51700091${String(i).padStart(3, "0")}`, `OTHER PROJECT ${String(i).padStart(2, "0")}`, "Thane", "400601", 99] as const);
const ALL = [...AREA, ...OTHERS];
const rankOf = new Map(ALL.map(([, name, , , r]) => [name.toUpperCase(), r]));

const row = ([rera, name, taluka, pincode]: readonly [string, string, string, string, number]) =>
  `${rera},${name},TEST DEVELOPERS PRIVATE LIMITED,Residential / Group Housing,ongoing,${taluka === "Thane" ? "Thane" : "Mumbai Suburban"},${taluka},${pincode},2024-01-15,2027-12-31,2027-12-31,100,2026-11-14`;

describe.skipIf(!TEST_URL)("area-first list + address + bbox (integration)", () => {
  let db: typeof import("./db");

  beforeAll(async () => {
    await resetTestDatabase(TEST_URL);
    process.env.DATABASE_URL = TEST_URL;
    process.env.AUTH_SECRET ??= "integration-test-secret-0123456789abcdef";
    const run = await import("./importer/run");
    const { importId } = await run.stageImport(Buffer.from([HEADER, ...ALL.map(row)].join("\n")), "areas.csv", null);
    await run.publishImport(importId, null);
    db = await import("./db");
    await db.execute(
      "INSERT INTO rera_project_details (rera_id, street, locality, village, taluka, district, pincode) VALUES (?, ?, ?, ?, ?, ?, ?)",
      ["P51700090008", "BHOOMI PARK ROAD", "MALAD WEST", "Borivali", "Borivali", "Mumbai Suburban", "400095"],
    );
    // Two located projects for the bbox check: one in Malad, one in Thane.
    await db.execute("UPDATE projects SET lat = 19.1870, lng = 72.8350, location_status = 'geocoded', location_accuracy_m = 1000 WHERE seed_rera_id = 'P51800090006'");
    await db.execute("UPDATE projects SET lat = 19.2183, lng = 72.9781, location_status = 'geocoded', location_accuracy_m = 50 WHERE seed_rera_id = 'P51700091000'");
  }, 180_000);

  afterAll(async () => {
    await db?.pool().end();
  });

  it("puts the priority areas first, in order, with stable pagination", async () => {
    const { listProjects, PAGE_SIZE } = await import("./projects");
    const { parseFilters } = await import("./filters");
    const p1 = await listProjects(parseFilters({}));
    const p2 = await listProjects(parseFilters({ page: "2" }));
    expect(p1.total).toBe(ALL.length);
    expect(p1.items).toHaveLength(PAGE_SIZE);
    const items = [...p1.items, ...p2.items];
    expect(new Set(items.map((i) => i.id)).size).toBe(ALL.length);
    const ranks = items.map((i) => rankOf.get(i.name.toUpperCase()));
    expect(ranks.slice(0, 8)).toEqual([1, 1, 2, 2, 3, 4, 5, 6]);
    expect(ranks.slice(8).every((r) => r === 99)).toBe(true);
    // Ranks never go down the list.
    expect(ranks).toEqual([...ranks].sort((a, b) => a! - b!));
  });

  it("keeps any other sort the user picks", async () => {
    const { listProjects } = await import("./projects");
    const { parseFilters } = await import("./filters");
    const byName = await listProjects(parseFilters({ sort: "name_asc" }));
    const names = byName.items.map((i) => i.name);
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b, "en", { sensitivity: "base" })));
    expect(rankOf.get(byName.items[0].name.toUpperCase())).not.toBe(1);
  });

  it("recomputes a project's rank after its address changes", async () => {
    const { listProjects } = await import("./projects");
    const { parseFilters } = await import("./filters");
    const { invalidateAreaRank, refreshAreaRanks } = await import("./area-rank-db");
    const [{ id }] = await db.query<{ id: number }>("SELECT id FROM projects WHERE seed_rera_id = 'P51700091025'");
    await db.execute("UPDATE projects SET address = 'Link Road, Goregaon West' WHERE id = ?", [id]);
    await invalidateAreaRank(Number(id));
    expect(await refreshAreaRanks({ onlyMissing: true })).toBe(1);
    const p1 = await listProjects(parseFilters({}));
    const idx = p1.items.findIndex((i) => i.id === Number(id));
    expect(idx).toBeGreaterThanOrEqual(0);
    expect(idx).toBeLessThan(10);
  });

  it("shows the real one-line address on cards (MahaRERA address first)", async () => {
    const { listProjects } = await import("./projects");
    const { parseFilters } = await import("./filters");
    const r = await listProjects(parseFilters({ q: "OMEGA" }));
    expect(r.items[0].address).toBe("Bhoomi Park Road, Malad West, Mumbai 400095");
    const zeta = await listProjects(parseFilters({ q: "ZETA" }));
    expect(zeta.items[0].address).toBe("Malad West, Mumbai 400064");
    expect(zeta.items[0].accuracyM).toBe(1000);
  });

  it("limits map points to a bbox and carries address + accuracy", async () => {
    const { mapPoints } = await import("./projects");
    const { parseFilters } = await import("./filters");
    const all = await mapPoints(parseFilters({}));
    expect(all.features).toHaveLength(2);
    const malad = await mapPoints(parseFilters({ bbox: "72.80,19.15,72.87,19.22" }));
    expect(malad.features.map((f) => f.properties.name)).toEqual(["Zeta Malad"]);
    expect(malad.features[0].properties.acc).toBe(1000);
    expect(malad.features[0].properties.addr).toBe("Malad West, Mumbai 400064");
    // Malformed / too large boxes are ignored (whole-region result), never an error.
    expect((await mapPoints(parseFilters({ bbox: "70,10,80,30" }))).features).toHaveLength(2);
  });
});
