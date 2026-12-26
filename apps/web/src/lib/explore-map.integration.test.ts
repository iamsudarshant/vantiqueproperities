/**
 * Explore map + filters (owner requests 2026-11-18), against a real test database:
 *  - "Search as I move the map": the list, counts and pins limited to the viewport (`view`);
 *  - slim pins + on-demand popup cards;
 *  - the District → Taluka → Locality (PIN code area) → Village cascade (options + filtering);
 *  - search suggestions with a short real address.
 * Runs only with TEST_DATABASE_URL (database name must end with _test; it is recreated).
 */
import { resetTestDatabase } from "@/test/pg-test-db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const TEST_URL = process.env.TEST_DATABASE_URL;
const HEADER =
  "rera_id,project_name,promoter_name,project_type,status,district,taluka,pincode,registration_date,original_completion,proposed_completion,total_units,as_of";
// [rera, name, district, taluka, pincode, status]
const ROWS: Array<[string, string, string, string, string, string]> = [
  ["P51800095001", "VIEW MALAD ONE", "Mumbai Suburban", "Borivali", "400064", "ongoing"],
  ["P51800095002", "VIEW MALAD TWO", "Mumbai Suburban", "Borivali", "400095", "ongoing"],
  ["P51800095003", "VIEW KANDIVALI", "Mumbai Suburban", "Borivali", "400067", "completed"],
  ["P51800095004", "VIEW ANDHERI", "Mumbai Suburban", "Andheri", "400053", "ongoing"],
  ["P51700095005", "VIEW THANE", "Thane", "Thane", "400601", "ongoing"],
  ["P51800095006", "VIEW PENDING MALAD", "Mumbai Suburban", "Borivali", "400064", "ongoing"],
];
const row = ([rera, name, district, taluka, pincode, status]: (typeof ROWS)[number]) =>
  `${rera},${name},TEST VIEW DEVELOPERS PRIVATE LIMITED,Residential / Group Housing,${status},${district},${taluka},${pincode},2024-01-15,2027-12-31,2027-12-31,100,2026-11-14`;

describe.skipIf(!TEST_URL)("explore map viewport + location cascade (integration)", () => {
  let db: typeof import("./db");
  const MALAD_VIEW = "72.80,19.15,72.87,19.22";

  beforeAll(async () => {
    await resetTestDatabase(TEST_URL);
    process.env.DATABASE_URL = TEST_URL;
    process.env.AUTH_SECRET ??= "integration-test-secret-0123456789abcdef";
    const run = await import("./importer/run");
    const { importId } = await run.stageImport(Buffer.from([HEADER, ...ROWS.map(row)].join("\n")), "view.csv", null);
    await run.publishImport(importId, null);
    db = await import("./db");
    const pin = (rera: string, lat: number, lng: number) =>
      db.execute("UPDATE projects SET lat = ?, lng = ?, location_status = 'geocoded', location_accuracy_m = 50 WHERE seed_rera_id = ?", [lat, lng, rera]);
    await pin("P51800095001", 19.187, 72.835); // Malad
    await pin("P51800095002", 19.19, 72.84); // Malad
    await pin("P51800095003", 19.205, 72.85); // Kandivali (inside the Malad view too)
    await pin("P51800095004", 19.12, 72.83); // Andheri (outside the view)
    await pin("P51700095005", 19.2183, 72.9781); // Thane (outside)
    await db.execute(
      `INSERT INTO rera_project_details (rera_id, street, locality, village, taluka, district, pincode) VALUES
        ('P51800095001', 'BHOOMI PARK ROAD', 'MALAD WEST', 'Malvani', 'Borivali', 'Mumbai Suburban', '400064'),
        ('P51800095002', 'Marve Road', 'Malad (W)', 'Valnai', 'Borivali', 'Mumbai Suburban', '400095'),
        ('P51800095006', NULL, NULL, 'Greater Mumbai (M Corp.) (Part) (802794)', 'Borivali', 'Mumbai Suburban', '400064')`,
    );
  }, 180_000);

  afterAll(async () => {
    await db?.pool().end();
  });

  it("limits the list and its counts to the map viewport (located projects only)", async () => {
    const { listProjects } = await import("./projects");
    const { parseFilters } = await import("./filters");
    const all = await listProjects(parseFilters({}));
    expect(all.total).toBe(ROWS.length);
    const inView = await listProjects(parseFilters({ view: MALAD_VIEW }));
    expect(inView.items.map((i) => i.name).sort()).toEqual(["View Kandivali", "View Malad One", "View Malad Two"]);
    expect(inView.total).toBe(3);
    expect(inView.located).toBe(3);
    // Combined with other filters.
    const ongoing = await listProjects(parseFilters({ view: MALAD_VIEW, status: "active" }));
    expect(ongoing.items.map((i) => i.name).sort()).toEqual(["View Malad One", "View Malad Two"]);
  });

  it("serves slim pins for the viewport and full cards on demand", async () => {
    const { mapCards, mapPins } = await import("./projects");
    const { parseFilters } = await import("./filters");
    const pins = await mapPins(parseFilters({ view: MALAD_VIEW }));
    expect(pins.features).toHaveLength(3);
    const p = pins.features.find((f) => f.properties.name === "View Malad One")!;
    expect(p.properties.slim).toBe(1);
    expect(Object.keys(p.properties).sort()).toEqual(["bk", "developer", "id", "ini", "loc", "logo", "name", "slim", "slug", "status"]);
    expect((await mapPins(parseFilters({}))).features).toHaveLength(5);
    const cards = await mapCards([p.id, 999999]);
    expect(cards.features).toHaveLength(1);
    expect(cards.features[0].properties.addr).toBe("Bhoomi Park Road, Malad West, Mumbai 400064");
    // Pending projects never get a card (no coordinates).
    const [{ id: pendingId }] = await db.query<{ id: number }>("SELECT id FROM projects WHERE seed_rera_id = 'P51800095006'");
    expect((await mapCards([Number(pendingId)])).features).toHaveLength(0);
  });

  it("builds the Taluka → Locality → Village options from the data, each level depending on the one above", async () => {
    const { locationFacets } = await import("./projects");
    const { parseFilters } = await import("./filters");
    // No district: no location options (the result also carries the other filters' facet counts).
    expect(await locationFacets(parseFilters({}))).toMatchObject({ talukas: [], localities: [], villages: [] });
    const district = await locationFacets(parseFilters({ district: "mumbai-suburban" }));
    expect(district.talukas.map((t) => [t.value, t.n])).toEqual(expect.arrayContaining([["borivali", 4], ["andheri", 1]]));
    expect(district.localities.map((l) => l.value).sort()).toEqual(["400053", "400064", "400067", "400095"]);
    expect(district.localities.find((l) => l.value === "400064")).toEqual({ value: "400064", label: "Malad West · 400064", n: 2 });
    // Junk village values (municipal corporation codes) are left out.
    expect(district.villages.map((v) => v.label)).toEqual(["Malvani", "Valnai"]);

    const taluka = await locationFacets(parseFilters({ district: "mumbai-suburban", taluka: "andheri" }));
    expect(taluka.localities.map((l) => l.value)).toEqual(["400053"]);
    expect(taluka.villages).toEqual([]);
    const locality = await locationFacets(parseFilters({ district: "mumbai-suburban", taluka: "borivali", locality: "400064" }));
    expect(locality.villages.map((v) => v.value)).toEqual(["Malvani"]);
  });

  it("filters the list by locality and village", async () => {
    const { listProjects } = await import("./projects");
    const { parseFilters } = await import("./filters");
    const loc = await listProjects(parseFilters({ district: "mumbai-suburban", locality: "400064" }));
    expect(loc.items.map((i) => i.name).sort()).toEqual(["View Malad One", "View Pending Malad"]);
    const vil = await listProjects(parseFilters({ district: "mumbai-suburban", village: "Valnai" }));
    expect(vil.items.map((i) => i.name)).toEqual(["View Malad Two"]);
  });

  it("suggests projects with a short real address", async () => {
    const { suggest } = await import("./projects");
    const items = await suggest("View", { showAddress: () => true });
    const one = items.find((i) => i.label === "View Malad One");
    expect(one?.sub).toBe("Bhoomi Park Road, Malad West");
    expect(items.find((i) => i.label === "View Pending Malad")?.sub).toBe("Malad West");
  });
});
