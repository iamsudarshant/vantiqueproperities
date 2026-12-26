import { describe, expect, it } from "vitest";
import {
  ADMIN_EDIT_SOURCE_TYPE, adminHoldsField, adminHoldsSection, heldKey, heldSet, mergeKeepsExisting, ROW_FIELD, SECTION_LOCK_FIELD,
} from "./merge-pure";

describe("admin-edit priority over automated merges", () => {
  const held = heldSet([
    { entity_type: "rera_project_details", entity_id: "P51800000373", field_name: "cts_survey_no" },
    { entity_type: "rera_unit_types", entity_id: "P51800000373:17", field_name: ROW_FIELD },
    { entity_type: "rera_buildings", entity_id: "P51800000373", field_name: SECTION_LOCK_FIELD },
    { entity_type: "litigation", entity_id: "P51800046272", field_name: SECTION_LOCK_FIELD },
  ]);

  it("fields: only the exact entity + column is held", () => {
    expect(adminHoldsField(held, "rera_project_details", "P51800000373", "cts_survey_no")).toBe(true);
    expect(adminHoldsField(held, "rera_project_details", "P51800000373", "land_area_sqm")).toBe(false);
    expect(adminHoldsField(held, "rera_project_details", "P51800046272", "cts_survey_no")).toBe(false);
    expect(heldKey("a", "b", "c")).toBe("a|b|c");
  });

  it("row sections: a section lock (row removed / added) or any admin-edited row holds the whole section", () => {
    expect(adminHoldsSection(held, "rera_buildings", "P51800000373")).toBe(true);
    expect(adminHoldsSection(held, "rera_unit_types", "P51800000373")).toBe(true);
    expect(adminHoldsSection(held, "rera_parking", "P51800000373")).toBe(false);
    expect(adminHoldsSection(held, "rera_unit_types", "P5180000037")).toBe(false); // prefix of another id
    expect(adminHoldsSection(held, "litigation", "P51800046272")).toBe(true);
    expect(adminHoldsSection(new Set(), "rera_buildings", "P51800000373")).toBe(false);
  });

  it("scalar merge rule: admin edits always win, even at lower confidence", () => {
    expect(mergeKeepsExisting({ sourceType: ADMIN_EDIT_SOURCE_TYPE, confidence: 0.8 }, 0.99)).toBe(true);
    expect(mergeKeepsExisting({ sourceType: ADMIN_EDIT_SOURCE_TYPE, confidence: 1 }, 0.85)).toBe(true);
  });

  it("scalar merge rule otherwise unchanged: newer capture replaces its own earlier value, never downgrade others", () => {
    expect(mergeKeepsExisting({ sourceType: "project_file", confidence: 0.95 }, 0.5)).toBe(false);
    expect(mergeKeepsExisting({ sourceType: null, confidence: 0.9 }, 0.85)).toBe(true);
    expect(mergeKeepsExisting({ sourceType: null, confidence: 0.6 }, 0.85)).toBe(false);
    expect(mergeKeepsExisting(null, 0.85)).toBe(false); // no provenance: 0.5 < 0.85
    expect(mergeKeepsExisting(null, 0.4)).toBe(true);
  });
});
