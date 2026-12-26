import { describe, expect, it } from "vitest";
import { inMaharashtra, isResidentialUnitType, ocIssued, validate, type RuleInput } from "./rules";

/** P51800046272 (Sushanku Avenue 36) reference values from the spec; unit-type split is illustrative. */
function sushanku(over: Partial<RuleInput> = {}): RuleInput {
  return {
    reraId: "P51800046272",
    status: "ongoing_extended",
    projectType: "residential",
    projectTotalUnits: 277,
    originalCompletion: "2025-12-31",
    revisedCompletion: "2026-11-30",
    buildings: [{ name: "Sushanku Avenue 36", totalUnits: 277, residentialUnits: 273, nonResidentialUnits: 4, ocStatus: null }],
    unitTypes: [
      { buildingName: "Sushanku Avenue 36", apartmentType: "1 BHK", carpetAreaSqm: 30.5, totalUnits: 180, bookedUnits: 120 },
      { buildingName: "Sushanku Avenue 36", apartmentType: "2 BHK", carpetAreaSqm: 45.2, totalUnits: 93, bookedUnits: 40 },
      { buildingName: "Sushanku Avenue 36", apartmentType: "Shop", carpetAreaSqm: 12, totalUnits: 4, bookedUnits: 0 },
    ],
    coordinates: [{ lat: 19.1602527, lng: 72.8400458, field: "rera_project_details.latitude/longitude" }],
    documentCategories: ["encumbrance", "qpr"],
    ...over,
  };
}

const rules = (i: RuleInput) => validate(i).issues.map((x) => `${x.rule}:${x.severity}`);

describe("validation rules", () => {
  it("passes the reference project and evaluates every applicable rule", () => {
    const r = validate(sushanku());
    expect(r.issues).toEqual([]);
    expect(r.evaluated).toEqual(["unit_totals_match", "booked_le_total", "completion_order", "carpet_area_range", "coords_in_maharashtra"]);
  });

  it("issues have the {rule, severity, message, fields} shape", () => {
    const [i] = validate(sushanku({ projectTotalUnits: 300 })).issues;
    expect(i).toEqual({ rule: "unit_totals_match", severity: "error", message: expect.stringContaining("277"), fields: expect.arrayContaining(["rera_registrations.total_units"]) });
  });

  it("unit totals: unit types vs buildings vs project", () => {
    expect(rules(sushanku({ projectTotalUnits: 280 }))).toEqual(["unit_totals_match:error"]);
    // Unit types cover residential only (273) → a warning, not an error.
    expect(rules(sushanku({ unitTypes: sushanku().unitTypes.slice(0, 2) }))).toEqual(["unit_totals_match:warning"]);
    expect(rules(sushanku({ unitTypes: [{ buildingName: null, apartmentType: "1 BHK", carpetAreaSqm: 30, totalUnits: 10, bookedUnits: 1 }] }))).toEqual(["unit_totals_match:error"]);
    // No buildings: unit types are compared with the project total.
    expect(rules(sushanku({ buildings: [], projectTotalUnits: 277 }))).toEqual([]);
    expect(rules(sushanku({ buildings: [], projectTotalUnits: 270 }))).toEqual(["unit_totals_match:error"]);
    // Building total derived from residential + non-residential when total is missing.
    expect(rules(sushanku({ buildings: [{ name: "A", totalUnits: null, residentialUnits: 273, nonResidentialUnits: 4, ocStatus: null }], unitTypes: [] }))).toEqual([]);
    // Nothing to compare → not evaluated.
    expect(validate(sushanku({ buildings: [], unitTypes: [], projectTotalUnits: null })).evaluated).not.toContain("unit_totals_match");
  });

  it("unit totals: per building when unit types name their building", () => {
    const i = sushanku({
      projectTotalUnits: 20,
      buildings: [
        { name: "A", totalUnits: 10, residentialUnits: 10, nonResidentialUnits: 0, ocStatus: null },
        { name: "B", totalUnits: 10, residentialUnits: 10, nonResidentialUnits: 0, ocStatus: null },
      ],
      unitTypes: [
        { buildingName: "A", apartmentType: "1 BHK", carpetAreaSqm: 30, totalUnits: 12, bookedUnits: 0 },
        { buildingName: "B", apartmentType: "1 BHK", carpetAreaSqm: 30, totalUnits: 8, bookedUnits: 0 },
      ],
    });
    const msgs = validate(i).issues.map((x) => x.message);
    expect(msgs).toHaveLength(2);
    expect(msgs[0]).toContain('"A"');
  });

  it("booked ≤ total", () => {
    const u = sushanku().unitTypes;
    expect(rules(sushanku({ unitTypes: [{ ...u[0], bookedUnits: 181 }, u[1], u[2]] }))).toEqual(["booked_le_total:error"]);
    expect(rules(sushanku({ unitTypes: [{ ...u[0], bookedUnits: -1 }, u[1], u[2]] }))).toEqual(["booked_le_total:error"]);
    expect(rules(sushanku({ unitTypes: [{ ...u[0], bookedUnits: 180 }, u[1], u[2]] }))).toEqual([]);
  });

  it("revised completion ≥ original", () => {
    expect(rules(sushanku({ revisedCompletion: "2025-06-30" }))).toEqual(["completion_order:error"]);
    expect(rules(sushanku({ revisedCompletion: "2025-12-31" }))).toEqual([]);
    expect(validate(sushanku({ revisedCompletion: null })).evaluated).not.toContain("completion_order");
  });

  it("residential carpet area 10–500 sqm; shops and non-residential projects are exempt", () => {
    const u = sushanku().unitTypes;
    expect(rules(sushanku({ unitTypes: [{ ...u[0], carpetAreaSqm: 9.5 }, u[1], u[2]] }))).toEqual(["carpet_area_range:warning"]);
    expect(rules(sushanku({ unitTypes: [u[0], { ...u[1], carpetAreaSqm: 501 }, u[2]] }))).toEqual(["carpet_area_range:warning"]);
    expect(rules(sushanku({ unitTypes: [u[0], u[1], { ...u[2], carpetAreaSqm: 2 }] }))).toEqual([]);
    expect(validate(sushanku({ projectType: "commercial" })).evaluated).not.toContain("carpet_area_range");
    expect(isResidentialUnitType("2BHK")).toBe(true);
    expect(isResidentialUnitType("Type A")).toBe(true);
    expect(isResidentialUnitType("Office")).toBe(false);
  });

  it("lat/long inside Maharashtra, flags swapped coordinates", () => {
    expect(inMaharashtra(19.1602527, 72.8400458)).toBe(true);
    expect(inMaharashtra(28.61, 77.2)).toBe(false); // Delhi
    const swapped = validate(sushanku({ coordinates: [{ lat: 72.84, lng: 19.16, field: "x" }] })).issues;
    expect(swapped).toHaveLength(1);
    expect(swapped[0].message).toContain("swapped");
    expect(rules(sushanku({ coordinates: [{ lat: 0, lng: 0, field: "x" }] }))).toEqual(["coords_in_maharashtra:error"]);
    expect(validate(sushanku({ coordinates: [] })).evaluated).not.toContain("coords_in_maharashtra");
  });

  it("Completed needs an OC document or an OC flag", () => {
    expect(rules(sushanku({ status: "completed" }))).toEqual(["completed_has_oc:warning"]);
    expect(rules(sushanku({ status: "completed", documentCategories: ["oc"] }))).toEqual([]);
    const b = sushanku().buildings[0];
    expect(rules(sushanku({ status: "completed", buildings: [{ ...b, ocStatus: "OC issued" }] }))).toEqual([]);
    expect(rules(sushanku({ status: "completed", buildings: [{ ...b, ocStatus: "OC not issued" }] }))).toEqual(["completed_has_oc:warning"]);
    expect(ocIssued("Applied")).toBe(false);
    expect(ocIssued("Part OC received")).toBe(true);
    expect(validate(sushanku()).evaluated).not.toContain("completed_has_oc");
  });
});
