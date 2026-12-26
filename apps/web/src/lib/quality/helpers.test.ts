import { describe, expect, it } from "vitest";
import { auditResult, csvCell, parseCsv, sample, toCsv } from "./audit";
import { evidenceDins, formatArea, quarterLabel, riskFlagLabel, sqmToSqft, summariseLinkingEvidence } from "./labels";
import { decideResolution } from "./reconcile";

describe("labels", () => {
  it("areas in sq m and sq ft", () => {
    expect(sqmToSqft(1487.32)).toBe(16009);
    expect(formatArea(1487.32)).toBe("1,487.32 sq m (16,009 sq ft)");
    expect(formatArea(null)).toBe("Unavailable");
    expect(quarterLabel("2026-Q2")).toBe("Apr–Jun 2026");
  });

  it("risk flags are phrased neutrally; unknown codes are humanised", () => {
    expect(riskFlagLabel("many_open_charges")).toMatch(/open charges/);
    expect(riskFlagLabel("some_new_flag")).toBe("Some new flag");
  });

  it("summarises resolver evidence without printing PAN values", () => {
    const json = JSON.stringify({ method: "entity_resolver", evidence: [
      { type: "shared_director:07654321", value: "07654321", developer_ids: [1, 2] },
      { type: "shared_pan", value: "ABCDE1234F", developer_ids: [1, 2] },
      { type: "shared_address", value: "1 MAIN ROAD MUMBAI", developer_ids: [1, 2] },
    ] });
    expect(evidenceDins(json)).toEqual(["07654321"]);
    const out = summariseLinkingEvidence(json, { dinName: () => "Ankush Ashok Gupta", devName: (id) => (id === 1 ? "Sushanku Realty" : "Sushanku Builders") });
    expect(out).toEqual([
      "Shared director: Ankush Ashok Gupta (DIN 07654321) (links Sushanku Realty, Sushanku Builders)",
      "Same PAN (links Sushanku Realty, Sushanku Builders)",
      "Same registered address: 1 MAIN ROAD MUMBAI (links Sushanku Realty, Sushanku Builders)",
    ]);
    expect(summariseLinkingEvidence("not json")).toEqual([]);
  });
});

describe("audit helpers", () => {
  it("samples 1% reproducibly, at least one", () => {
    const ids = Array.from({ length: 1000 }, (_, i) => `P${i}`);
    expect(sample(ids, 0.01, 1)).toHaveLength(10);
    expect(sample(ids, 0.01, 1)).toEqual(sample(ids, 0.01, 1));
    expect(sample(ids, 0.01, 2)).not.toEqual(sample(ids, 0.01, 1));
    expect(sample(["a"], 0.01, 1)).toEqual(["a"]);
  });

  it("CSV round-trips and neutralises formulas", () => {
    expect(csvCell('a,"b"')).toBe('"a,""b"""');
    expect(csvCell("=HYPERLINK(1)")).toBe("'=HYPERLINK(1)");
    const csv = toCsv(["x", "y"], [["1", "a\nb"], [null, "c"]]);
    expect(parseCsv(csv)).toEqual([["x", "y"], ["1", "a\nb"], ["", "c"]]);
  });

  it("accuracy = correct / judged; blanks and unverifiable excluded", () => {
    const csv = toCsv(["sample_id", "auditor_verdict"], [["1", "correct"], ["2", "Correct"], ["3", "incorrect"], ["4", ""], ["5", "unverifiable"]]);
    expect(auditResult("f.csv", csv)).toMatchObject({ rows: 5, judged: 3, correct: 2, incorrect: 1, unverifiable: 1, accuracy: 2 / 3 });
  });
});

describe("MahaRERA wins", () => {
  it("decides by source", () => {
    expect(decideResolution("MahaRERA project page (manual capture)", "Housing.com feed")).toBe("maharera_wins");
    expect(decideResolution("99acres", "maharera_portal")).toBe("maharera_wins");
    expect(decideResolution("MahaRERA project page", "AskRera MahaRERA CSV (CC BY 4.0)")).toBe("maharera_wins");
    expect(decideResolution("PortalA", "PortalB")).toBe("manual");
    expect(decideResolution("MahaRERA page", "MahaRERA document")).toBe("manual");
  });
});
