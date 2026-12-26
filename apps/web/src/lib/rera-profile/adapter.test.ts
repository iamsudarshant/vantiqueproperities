import { describe, expect, it } from "vitest";
import { mahareraPortalAdapter } from "./adapter";

describe("maharera_portal adapter", () => {
  it("never fetches: returns blocked_auth / NO_PUBLIC_API for the manual queue", async () => {
    const r = await mahareraPortalAdapter().run("p51800046272");
    expect(r).toMatchObject({ task_id: "phase1:P51800046272:maharera_portal", status: "blocked_auth", error_code: "NO_PUBLIC_API", records: {} });
    expect(r.notes).toContain("/admin/rera/P51800046272");
  });

  it("rejects malformed RERA numbers", async () => {
    expect((await mahareraPortalAdapter().run("X123")).error_code).toBe("INVALID_RERA_NO");
  });

  it("maps an official release record into the hand-off contract", async () => {
    const r = await mahareraPortalAdapter({
      sourceName: "MahaRERA official release (test)",
      get: async (id) => (id === "P51800046272" ? { sourceUrl: "https://example.gov.in/release.json", details: { land_area_sqm: 1487.32 }, buildings: [{ building_name: "B1", total_units: 277 }] } : null),
    }).run("P51800046272");
    expect(r.status).toBe("done");
    expect(r.records.building[0]).toMatchObject({ building_name: "B1", rera_no: "P51800046272", _provenance: { extraction_method: "api" } });
    expect(r.records.project[0]._provenance.fetched_at).toMatch(/\+05:30$/);
  });
});
