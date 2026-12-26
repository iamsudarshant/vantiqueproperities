import { describe, expect, it } from "vitest";
import {
  diffValues, display, fieldSchema, GROUPS, metaSchema, normValue, parseValues, rawFromForm, reviewSchema, rowKeySchema, ROWS, toInput,
  type FieldSpec,
} from "./specs";

const f = (o: Partial<FieldSpec> & Pick<FieldSpec, "type">): FieldSpec => ({ col: "x", label: "X", ...o });

describe("fieldSchema (zod per input)", () => {
  it("integers: strips Indian digit grouping, rejects decimals and out-of-range", () => {
    const s = fieldSchema(f({ type: "int", max: 100_000 }));
    expect(s.parse("12 000")).toBe(12000);
    expect(s.parse("1,200")).toBe(1200);
    expect(s.safeParse("12.5").success).toBe(false);
    expect(s.safeParse("-1").success).toBe(false);
    expect(s.safeParse("100001").success).toBe(false);
    expect(s.safeParse("abc").success).toBe(false);
  });
  it("decimals and ranges", () => {
    const lat = fieldSchema(f({ type: "decimal", min: 15.5, max: 22.1 }));
    expect(lat.parse("19.1888023")).toBe(19.1888023);
    expect(lat.safeParse("12.0").success).toBe(false);
    expect(lat.safeParse("19,5").success).toBe(false); // grouping commas are stripped: 195 is out of range, never guessed as 19.5
  });
  it("dates must be real calendar dates", () => {
    const d = fieldSchema(f({ type: "date" }));
    expect(d.parse("2027-12-31")).toBe("2027-12-31");
    expect(d.safeParse("2027-02-30").success).toBe(false);
    expect(d.safeParse("31/12/2027").success).toBe(false);
  });
  it("booleans, enums, urls and patterns", () => {
    expect(fieldSchema(f({ type: "bool" })).parse("1")).toBe(1);
    expect(fieldSchema(f({ type: "bool" })).parse("0")).toBe(0);
    expect(fieldSchema(f({ type: "bool" })).safeParse("yes").success).toBe(false);
    const forum = ROWS.litigation.fields.find((x) => x.col === "forum")!;
    expect(fieldSchema(forum).safeParse("high_court").success).toBe(true);
    expect(fieldSchema(forum).safeParse("supreme_court").success).toBe(false);
    expect(fieldSchema(f({ type: "url" })).safeParse("javascript:alert(1)").success).toBe(false);
    expect(fieldSchema(f({ type: "url" })).safeParse("https://maharera.maharashtra.gov.in/x").success).toBe(true);
    const pin = GROUPS.registration.fields.find((x) => x.col === "pincode")!;
    expect(fieldSchema(pin).safeParse("40006").success).toBe(false);
    expect(fieldSchema(pin).safeParse("400064").success).toBe(true);
  });
});

describe("parseValues", () => {
  it("empty → NULL (never a default), required → error, upper-cases codes", () => {
    const r = parseValues(GROUPS.declarations.fields, { litigation_declared: "", bank_name: "  HDFC   Bank ", bank_ifsc: "hdfc0001234" });
    expect(r).toEqual({ ok: true, values: { litigation_declared: null, investor_other_than_promoter: null, has_financial_encumbrance: null, bank_name: "HDFC Bank", bank_ifsc: "HDFC0001234" } });
    const req = parseValues(ROWS.buildings.fields, { building_name: "  " });
    expect(req.ok).toBe(false);
    if (!req.ok) expect(req.errors.building_name).toBe("Required.");
  });
  it("collects one message per invalid field", () => {
    const r = parseValues(ROWS.buildings.fields, { building_name: "A", sanctioned_floors: "ten", total_units: "-3" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(Object.keys(r.errors).sort()).toEqual(["sanctioned_floors", "total_units"]);
  });
  it("cross-field rules: revised completion ≥ original, both coordinates, booked ≤ total", () => {
    const st = parseValues(GROUPS.status.fields, { original_completion: "2027-12-31", revised_completion: "2026-01-01" }, GROUPS.status.refine);
    expect(st.ok).toBe(false);
    if (!st.ok) expect(st.errors.revised_completion).toMatch(/cannot be before/);
    const addr = parseValues(GROUPS.address.fields, { latitude: "19.1" }, GROUPS.address.refine);
    expect(addr.ok).toBe(false);
    if (!addr.ok) expect(addr.errors.longitude).toMatch(/both/);
    const units = parseValues(ROWS.unitTypes.fields, { apartment_type: "2BHK", total_units: "10", booked_units: "11" }, ROWS.unitTypes.refine);
    expect(units.ok).toBe(false);
    expect(parseValues(ROWS.unitTypes.fields, { apartment_type: "2BHK", total_units: "10", booked_units: "10" }, ROWS.unitTypes.refine).ok).toBe(true);
  });
  it("ignores keys outside the spec (only spec'd columns are ever written)", () => {
    const r = parseValues(ROWS.agents.fields, { agent_name: "A", rera_id: "P00000000000", "id; DROP TABLE x": "1" });
    expect(r).toEqual({ ok: true, values: { agent_name: "A", agent_rera_no: null } });
  });
  it("rawFromForm reads the prefixed inputs", () => {
    const fd = new Map<string, string>([["f_agent_name", "Asha"], ["agent_name", "ignored"]]);
    expect(rawFromForm(ROWS.agents.fields, fd)).toEqual({ agent_name: "Asha", agent_rera_no: "" });
  });
});

describe("normValue / diffValues / display", () => {
  const fields = GROUPS.land.fields;
  it("DECIMAL strings, dates and booleans compare by value", () => {
    expect(normValue({ type: "decimal" }, "1601.30")).toBe(1601.3);
    expect(normValue({ type: "date" }, "2026-01-01 00:00:00")).toBe("2026-01-01");
    expect(normValue({ type: "bool" }, 1)).toBe(1);
    expect(normValue({ type: "text" }, "")).toBeNull();
  });
  it("only changed columns are reported", () => {
    const before = { cts_survey_no: "1447,1459", land_area_sqm: "1601.30", boundary_east: null };
    const after = { ...Object.fromEntries(fields.map((x) => [x.col, null])), cts_survey_no: "1447, 1459 (corrected)", land_area_sqm: 1601.3 };
    expect(diffValues(fields, before, after)).toEqual([{ col: "cts_survey_no", before: "1447,1459", after: "1447, 1459 (corrected)" }]);
    expect(diffValues(fields, null, { cts_survey_no: "1" })).toEqual([{ col: "cts_survey_no", before: null, after: "1" }]);
  });
  it("form defaults and display text", () => {
    const b = GROUPS.declarations.fields[0];
    expect(toInput(b, 0)).toBe("0");
    expect(toInput(b, null)).toBe("");
    expect(display(b, 1)).toBe("Yes");
    expect(display(ROWS.litigation.fields[0], "high_court")).toBe("Bombay High Court");
    expect(display({ col: "n", label: "n", type: "int" }, "120000")).toBe("1,20,000");
  });
});

describe("action envelopes", () => {
  it("meta: project id, registration number and a source note are required", () => {
    expect(metaSchema.safeParse({ projectId: "12", reraId: "p51800046272", sourceNote: "MahaRERA page 18/11", verified: false }).success).toBe(true);
    const bad = metaSchema.safeParse({ projectId: "x", reraId: "ABC", sourceNote: "abc", verified: false });
    expect(bad.success).toBe(false);
    if (!bad.success) expect(bad.error.issues.map((i) => i.path[0]).sort()).toEqual(["projectId", "reraId", "sourceNote"]);
  });
  it("only known sections and review states", () => {
    expect(rowKeySchema.safeParse("buildings").success).toBe(true);
    expect(rowKeySchema.safeParse("users").success).toBe(false);
    expect(reviewSchema.safeParse({ kind: "litigation", id: "3", status: "accepted" }).success).toBe(true);
    expect(reviewSchema.safeParse({ kind: "litigation", id: "3", status: "deleted" }).success).toBe(false);
  });
  it("every row table and group column is a plain identifier", () => {
    for (const s of [...Object.values(GROUPS), ...Object.values(ROWS)]) for (const x of s.fields) expect(x.col).toMatch(/^[a-z_][a-z0-9_]*$/);
  });
});
