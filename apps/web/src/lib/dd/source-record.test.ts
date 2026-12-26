import { describe, expect, it } from "vitest";
import { MAHARERA_ASSESSMENT_SHORT } from "./source-label";
import { recordLabel, scrub } from "./source-record";

describe("evidence labels (no file names, no tiles)", () => {
  it("labels a record by id, registration and project", () => {
    expect(recordLabel(89, "P51800004400", "Shreeji Atlantis Wing A")).toBe("MahaRERA assessment record #89 · P51800004400 Shreeji Atlantis Wing A");
    expect(recordLabel(3, null, null)).toBe("MahaRERA assessment record #3 · registration not identified");
  });
  it("scrubs file names, tiles and screenshot wording from stored text", () => {
    const out = scrub("project_file #89 maharerait.maharashtra.gov.in_public_project_view_8908.png tile 0")!;
    expect(out).toBe(MAHARERA_ASSESSMENT_SHORT);
    expect(scrub("MahaRERA page (owner screenshot), tiles 0, 1")).toBe(MAHARERA_ASSESSMENT_SHORT);
    expect(scrub("see maharerait.maharashtra.gov.in_public_project_view_1309 (1).png")).not.toMatch(/public_project_view|png/);
    expect(scrub("Hearing scheduled")).toBe("Hearing scheduled");
    expect(scrub(null)).toBeNull();
  });
});
