import { describe, expect, it } from "vitest";
import { hasQprValues, parseQpr } from "./qpr";

/*
 * Synthetic fixtures written to resemble typical MahaRERA QPR / Form 1-3 wording (not copied from a real filing).
 */
const QPR_FULL = `MAHARASHTRA REAL ESTATE REGULATORY AUTHORITY
QUARTERLY PROGRESS REPORT
Project Registration Number : P51800000001
Quarter ending : 30/09/2025
Name of Project : SAMPLE TOWERS
Number of apartments booked/sold : 148
Percentage of completion of the project : 62.5 %
Amount utilised from the designated account (Rs.) : 45,60,00,000
`;

const FORM1_TABLE = `FORM 1
ARCHITECT'S CERTIFICATE
(To be issued on completion of each of the activities)
For the quarter ended 31st December, 2025
Sr. No. Tasks / Activity Percentage of work done
1 Excavation 100%
2 Number of Basements and Plinth 100%
3 Number of Podiums 80%
4 Stilt Floor 40%
Overall percentage of work done : 58.25%
`;

const FORM3_LAKHS = `FORM 3
CHARTERED ACCOUNTANT'S CERTIFICATE
Quarter: April - June 2026
Total Estimated Cost of the Real Estate Project (Rs. in lakhs) : 9,800.00
Total amount withdrawn from the designated account till date (Rs. in lakhs) : 3,456.78
`;

const CRORE_INLINE = `Quarterly update — 2026-Q1
Units booked : 52
Funds utilised : Rs. 12.5 crore
Overall progress (%) : 33
`;

describe("parseQpr", () => {
  it("extracts all four labelled values from a QPR", () => {
    const p = parseQpr(QPR_FULL);
    expect(p.quarter).toBe("2025-Q3");
    expect(p.constructionPct).toBe(62.5);
    expect(p.unitsBooked).toBe(148);
    expect(p.fundsUtilised).toBe(456_000_000);
    expect(p.evidence.quarter).toContain("30/09/2025");
    expect(hasQprValues(p)).toBe(true);
  });

  it("uses only the overall percentage, never the per-task table rows", () => {
    const p = parseQpr(FORM1_TABLE);
    expect(p.quarter).toBe("2025-Q4");
    expect(p.constructionPct).toBe(58.25);
    expect(p.unitsBooked).toBeNull();
    expect(p.fundsUtilised).toBeNull();
  });

  it("reads a month-range quarter and a lakh unit stated in the label", () => {
    const p = parseQpr(FORM3_LAKHS);
    expect(p.quarter).toBe("2026-Q2");
    expect(p.fundsUtilised).toBe(345_678_000);
    // "Total Estimated Cost" is not funds utilised.
    expect(p.constructionPct).toBeNull();
  });

  it("handles ISO quarter, crore suffix and '(%)' in the label", () => {
    const p = parseQpr(CRORE_INLINE);
    expect(p.quarter).toBe("2026-Q1");
    expect(p.unitsBooked).toBe(52);
    expect(p.fundsUtilised).toBe(125_000_000);
    expect(p.constructionPct).toBe(33);
  });

  it("returns null when nothing is clearly labelled", () => {
    const p = parseQpr("Project: Sample\nThe work is progressing well and about 60% is done.\nWe sold many flats.\nQ3 FY26");
    expect(p).toMatchObject({ quarter: null, constructionPct: null, unitsBooked: null, fundsUtilised: null });
    expect(p.notes.join(" ")).toMatch(/financial-year quarter/);
    expect(hasQprValues(p)).toBe(false);
  });

  it("refuses conflicting values instead of picking one", () => {
    const p = parseQpr("Quarter ending 30/06/2025\nQuarter ending 30/09/2025\nUnits booked : 10\nNumber of units booked : 12");
    expect(p.quarter).toBeNull();
    expect(p.unitsBooked).toBeNull();
    expect(p.notes.some((n) => n.includes("conflicting"))).toBe(true);
  });

  it("rejects a non-quarter-end month and an out-of-range percentage", () => {
    const p = parseQpr("Quarter ending 15/08/2025\nPercentage of completion : 140 %");
    expect(p.quarter).toBeNull();
    expect(p.constructionPct).toBeNull();
  });

  it("rejects a month range that is not a calendar quarter", () => {
    expect(parseQpr("Quarter: May - July 2025").quarter).toBeNull();
  });

  it("does not take a percentage as a booked-unit count", () => {
    expect(parseQpr("Units booked : 45%").unitsBooked).toBeNull();
  });
});
