import { describe, expect, it } from "vitest";
import { validateManualLegal, type ManualLegalInput } from "./store";

const ok: ManualLegalInput = {
  target: "rera:P51800046272", forum: "maharera_complaint", caseNo: "CC006000000123456", summary: "Complaint by an allottee seeking possession; order passed.",
  sourceUrl: "https://maharera.maharashtra.gov.in/some/order.pdf", filingDate: "05/01/2024",
};

describe("validateManualLegal", () => {
  it("accepts a complete entry and normalises dates", () => {
    const v = validateManualLegal(ok);
    expect(v.target).toEqual({ kind: "rera", reraId: "P51800046272" });
    expect(v.filingDate).toBe("2024-01-05");
    expect(v.sourceUrl).toBe("https://maharera.maharashtra.gov.in/some/order.pdf");
  });
  it("accepts a promoter target", () => {
    expect(validateManualLegal({ ...ok, target: "dev:42" }).target).toEqual({ kind: "dev", developerId: 42 });
  });
  it("requires a source URL (http/https only)", () => {
    expect(() => validateManualLegal({ ...ok, sourceUrl: "" })).toThrow(/source URL is required/);
    expect(() => validateManualLegal({ ...ok, sourceUrl: "javascript:alert(1)" })).toThrow(/http/);
  });
  it("requires a picked target, a known forum, a case number and a short summary", () => {
    expect(() => validateManualLegal({ ...ok, target: "Lodha" })).toThrow(/Pick the project or promoter/);
    expect(() => validateManualLegal({ ...ok, forum: "supreme_court" })).toThrow(/forum/);
    expect(() => validateManualLegal({ ...ok, caseNo: "  " })).toThrow(/Case number/);
    expect(() => validateManualLegal({ ...ok, summary: "short" })).toThrow(/summary/);
    expect(() => validateManualLegal({ ...ok, summary: "x".repeat(601) })).toThrow(/600/);
  });
  it("rejects impossible dates", () => {
    expect(() => validateManualLegal({ ...ok, orderDate: "31/02/2024" })).toThrow(/real date/);
    expect(() => validateManualLegal({ ...ok, nextDate: "tomorrow" })).toThrow(/YYYY-MM-DD/);
  });
});
