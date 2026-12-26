/**
 * Developer directory + developer (brand) mapping against a real test database: project-name search on /developers,
 * confirmed-only public mapping, per-project overrides, audit trail, and the /projects index.
 * Runs only with DIRECTORY_TEST_DATABASE_URL or TEST_DATABASE_URL (database name must end with _test; it is dropped and recreated), e.g.
 *   DIRECTORY_TEST_DATABASE_URL=postgres://vpapp:vpapp_local@127.0.0.1:5433/vpapp_directory_test npx vitest run src/lib/developer-directory
 */
import { resetTestDatabase } from "@/test/pg-test-db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const TEST_URL = process.env.DIRECTORY_TEST_DATABASE_URL ?? process.env.TEST_DATABASE_URL;
const HEADER =
  "rera_id,project_name,promoter_name,project_type,status,district,taluka,pincode,registration_date,original_completion,proposed_completion,total_units,as_of";
// [rera, project, promoter, status, taluka, pincode, units]
const ROWS: Array<[string, string, string, string, string, string, number]> = [
  ["P51800070001", "ACME TOWERS - TOWER A", "ACME HOMES PRIVATE LIMITED", "ongoing", "Borivali", "400064", 500],
  ["P51800070002", "ACME TOWERS - TOWER B", "ACME HOMES PRIVATE LIMITED", "ongoing", "Borivali", "400064", 300],
  ["P51800070003", "ACME GARDENS", "ACME HOMES PRIVATE LIMITED", "completed", "Borivali", "400067", 200],
  ["P51800070004", "BHOOMI PARK", "KESTREL SKYLINE LLP", "ongoing", "Borivali", "400067", 120],
  ["P51800070005", "ACME HEIGHTS", "KESTREL SKYLINE LLP", "ongoing", "Borivali", "400067", 90],
  ["P51800070006", "ZEN ONE", "ZEN SPV LLP", "ongoing", "Andheri", "400053", 50],
  ["P51800070007", "ACME POINT", "ACME VENTURES LLP", "ongoing", "Andheri", "400053", 60],
  ["P51700070008", "QUIET NEST", "UNRELATED BUILDERS", "ongoing", "Thane", "400601", 40],
  ["P51700070009", "LONE STAR", "UNRELATED BUILDERS", "completed", "Thane", "400601", 30],
];
const csv = ROWS.map(
  ([rera, name, promoter, status, taluka, pin, units]) =>
    `${rera},${name},${promoter},Residential / Group Housing,${status},${taluka === "Thane" ? "Thane" : "Mumbai Suburban"},${taluka},${pin},2024-01-15,2027-12-31,2027-12-31,${units},2026-11-14`,
);

describe.skipIf(!TEST_URL)("developer directory + mapping (integration)", () => {
  let dir: typeof import("./developer-directory");
  let core: typeof import("./directory-core");
  let map: typeof import("./entities/developer-mapping-db");
  let db: typeof import("./db");
  let editor = 0;
  const dev: Record<string, number> = {};
  const proj: Record<string, number> = {};
  let brandId = 0;
  let brandSlug = "";

  beforeAll(async () => {
    await resetTestDatabase(TEST_URL);
    process.env.DATABASE_URL = TEST_URL;
    process.env.AUTH_SECRET ??= "integration-test-secret-0123456789abcdef";
    const run = await import("./importer/run");
    const { importId } = await run.stageImport(Buffer.from([HEADER, ...csv].join("\n")), "directory.csv", null);
    await run.publishImport(importId, null);
    db = await import("./db");
    const { ensureAreaRanks } = await import("./area-rank-db");
    await ensureAreaRanks();
    dir = await import("./developer-directory");
    core = await import("./directory-core");
    map = await import("./entities/developer-mapping-db");
    editor = (await db.execute("INSERT INTO users (email, role) VALUES ('dir-editor@example.test', 'editor')")).insertId;
    for (const r of await db.query<{ id: number; legal_name: string }>("SELECT id, legal_name FROM developers")) dev[r.legal_name] = Number(r.id);
    for (const r of await db.query<{ id: number; name: string }>("SELECT id, name FROM projects")) proj[r.name] = Number(r.id);
  }, 180_000);

  afterAll(async () => {
    await db?.pool().end();
  });

  const D = (q: Record<string, string>) => core.developerDirectorySchema.parse(q);
  const P = (q: Record<string, string>) => core.projectIndexSchema.parse(q);

  it("finds a developer by one of its project names", async () => {
    const r = await dir.listDirectory(D({ q: "Bhoomi Park" }));
    expect(r.items).toHaveLength(1);
    expect(r.items[0]).toMatchObject({ kind: "promoter", name: "Kestrel Skyline LLP", matchedProject: { name: "Bhoomi Park" } });
  });

  it("lists every promoter before any mapping, with 'known for' by units", async () => {
    const r = await dir.listDirectory(D({}));
    expect(r.total).toBe(5);
    const acme = r.items.find((i) => i.name === "Acme Homes Private Limited")!;
    expect(acme.knownFor[0]).toMatchObject({ units: 800, phases: 2 });
    expect(acme.knownFor.map((k) => k.name)).toEqual(["Acme Towers - Tower A", "Acme Gardens"]);
    const malad = await dir.listDirectory(D({ area: "malad" }));
    expect(malad.items.map((i) => i.name)).toEqual(["Acme Homes Private Limited"]);
    const letterZ = await dir.listDirectory(D({ letter: "Z" }));
    expect(letterZ.items.map((i) => i.name)).toEqual(["Zen Spv LLP"]);
  });

  it("suggests promoters from real signals only and never links them by itself", async () => {
    brandId = await map.createBrand("Acme Group", "https://acme.example", editor);
    const sug = await map.suggestPromotersForBrand(brandId);
    const ids = sug.map((s) => s.developerId);
    expect(ids).toEqual(expect.arrayContaining([dev["ACME HOMES PRIVATE LIMITED"], dev["ACME VENTURES LLP"]]));
    // Kestrel Skyline has an Acme-named project ("ACME HEIGHTS"): project signal.
    expect(sug.find((s) => s.developerId === dev["KESTREL SKYLINE LLP"])?.signals.map((s) => s.kind)).toContain("project");
    expect(ids).not.toContain(dev["UNRELATED BUILDERS"]);
    const [{ n }] = await db.query<{ n: number }>("SELECT COUNT(*) n FROM brand_links");
    expect(Number(n)).toBe(0);
  });

  it("rolls confirmed promoters up into one developer; suggested links stay private", async () => {
    await map.linkPromoters({ groupId: brandId, developerIds: [dev["ACME HOMES PRIVATE LIMITED"], dev["KESTREL SKYLINE LLP"]], status: "confirmed", evidence: "brochure lists both companies", confidence: 0.9, userId: editor });
    await map.linkPromoters({ groupId: brandId, developerIds: [dev["ACME VENTURES LLP"]], status: "suggested", evidence: "same first word only", confidence: 0.5, userId: editor, fromSuggestions: true });
    dir.clearDirectoryCache();
    const r = await dir.listDirectory(D({}));
    const names = r.items.map((i) => i.name);
    expect(names).toContain("Acme Group");
    expect(names).toContain("Acme Ventures LLP"); // suggested: still its own card
    expect(names).not.toContain("Acme Homes Private Limited");
    const acme = r.items.find((i) => i.name === "Acme Group")!;
    expect(acme).toMatchObject({ kind: "brand", projects: 5, entities: 2 });
    const hit = await dir.listDirectory(D({ q: "Bhoomi Park" }));
    expect(hit.items[0]).toMatchObject({ name: "Acme Group", matchedProject: { name: "Bhoomi Park" } });
    // Searching a member's legal name finds the developer, without a "developer of" line.
    const byLegal = await dir.listDirectory(D({ q: "Kestrel" }));
    expect(byLegal.items[0]).toMatchObject({ name: "Acme Group", matchedProject: null });
    const b = await dir.getBrand(acme.slug);
    brandSlug = acme.slug;
    expect(b?.members.map((m) => m.legalName).sort()).toEqual(["ACME HOMES PRIVATE LIMITED", "KESTREL SKYLINE LLP"]);
    expect(await dir.publicBrandOfProject(proj["BHOOMI PARK"])).toMatchObject({ name: "Acme Group", via: "link" });
    expect(await dir.publicBrandOfProject(proj["ACME POINT"])).toBeNull();
    expect(await dir.confirmedBrandOfPromoter(dev["ACME VENTURES LLP"])).toBeNull();
  });

  it("applies a per-project override and lists the developer's projects", async () => {
    await map.setProjectOverride(brandId, proj["ZEN ONE"], "developer website lists Zen One", editor);
    dir.clearDirectoryCache();
    expect(await dir.publicBrandOfProject(proj["ZEN ONE"])).toMatchObject({ name: "Acme Group", via: "override" });
    const all = await dir.listBrandProjects(brandId, { activeOnly: false, page: 1 });
    expect(all.total).toBe(6);
    const active = await dir.listBrandProjects(brandId, { activeOnly: true, page: 1 });
    expect(active.items.map((i) => i.name).sort()).toEqual(["Acme Heights", "Acme Towers - Tower A", "Acme Towers - Tower B", "Bhoomi Park", "Zen One"]);
    const r = await dir.listDirectory(D({}));
    expect(r.items.map((i) => i.name)).not.toContain("Zen Spv LLP"); // its only project now belongs to Acme Group
  });

  it("searches the project index by name, developer, area and RERA ID", async () => {
    dir.clearDirectoryCache();
    expect((await dir.listProjectIndex(P({}))).total).toBe(ROWS.length);
    const byBrand = await dir.listProjectIndex(P({ q: "acme group" }));
    expect(byBrand.items.map((i) => i.name)).toContain("Zen One");
    expect(byBrand.items.find((i) => i.name === "Bhoomi Park")?.brand).toBe("Acme Group");
    expect((await dir.listProjectIndex(P({ q: "unrelated" }))).total).toBe(2);
    expect((await dir.listProjectIndex(P({ q: "P51800070004" }))).items.map((i) => i.name)).toEqual(["Bhoomi Park"]);
    const malad = await dir.listProjectIndex(P({ area: "malad" }));
    expect(malad.items.map((i) => i.name).sort()).toEqual(["Acme Towers - Tower A", "Acme Towers - Tower B"]);
    expect((await dir.listProjectIndex(P({ q: "kandivali" }))).total).toBe(3); // area word matches the precomputed rank
    expect((await dir.listProjectIndex(P({ status: "completed" }))).total).toBe(2);
    expect((await dir.listProjectIndex(P({ district: "no-such-district" }))).total).toBe(0);
  });

  it("confirms, unlinks and removes overrides with an audit trail", async () => {
    const changed = await map.changeMembers(brandId, [dev["ACME VENTURES LLP"]], "confirm", editor, "");
    expect(changed).toBe(1);
    await map.changeMembers(brandId, [dev["KESTREL SKYLINE LLP"]], "unlink", editor, "not part of Acme after all");
    // Promoters not linked to this developer are ignored.
    expect(await map.changeMembers(brandId, [dev["UNRELATED BUILDERS"]], "unlink", editor, "")).toBe(0);
    expect(await map.removeProjectOverride(brandId, proj["ZEN ONE"], editor)).toBe(true);
    dir.clearDirectoryCache();
    expect(await dir.publicBrandOfProject(proj["ACME POINT"])).toMatchObject({ name: "Acme Group" });
    expect(await dir.publicBrandOfProject(proj["BHOOMI PARK"])).toBeNull();
    expect(await dir.publicBrandOfProject(proj["ZEN ONE"])).toBeNull();
    const audit = await db.query<{ action: string; actor_id: number; entity_type: string }>("SELECT action, actor_id, entity_type FROM audit_log WHERE action LIKE 'brand.%' ORDER BY id");
    const actions = audit.map((a) => a.action);
    for (const a of ["brand.create", "brand.update", "brand.link", "brand.confirm_link", "brand.unlink", "brand.override_set", "brand.override_remove"]) expect(actions).toContain(a);
    expect(audit.every((a) => Number(a.actor_id) === editor)).toBe(true);
    const links = await db.query<{ status: string; unlinked_at: string | null; developer_id: number }>("SELECT status, unlinked_at, developer_id FROM brand_links ORDER BY id");
    expect(links.find((l) => Number(l.developer_id) === dev["KESTREL SKYLINE LLP"])?.unlinked_at).not.toBeNull();
    expect((await dir.getBrand(brandSlug))?.members.map((m) => m.legalName).sort()).toEqual(["ACME HOMES PRIVATE LIMITED", "ACME VENTURES LLP"]);
  });

  it("rejects a duplicate developer name", async () => {
    await expect(map.createBrand("acme group", null, editor)).rejects.toThrow(/already exists/);
  });
});
