import { describe, expect, it } from "vitest";
import { formatInr, formatMonthYear, isValidReraId, monthsBetween } from "./format";

describe("formatInr", () => {
  it("formats crores and lakhs", () => {
    expect(formatInr(12_500_000)).toBe("₹1.25 Cr");
    expect(formatInr(10_000_000)).toBe("₹1 Cr");
    expect(formatInr(4_500_000)).toBe("₹45 L");
    expect(formatInr(95_000)).toBe("₹95,000");
  });
  it("never shows zero or blank for missing prices", () => {
    expect(formatInr(null)).toBe("Unavailable");
    expect(formatInr(undefined)).toBe("Unavailable");
    expect(formatInr(0)).toBe("Unavailable");
    expect(formatInr(Number.NaN)).toBe("Unavailable");
  });
});

describe("formatMonthYear", () => {
  it("formats ISO dates", () => {
    expect(formatMonthYear("2027-12-31")).toBe("Dec 2027");
    expect(formatMonthYear("2026-01-01")).toBe("Jan 2026");
  });
  it("handles missing/invalid", () => {
    expect(formatMonthYear("")).toBe("Unavailable");
    expect(formatMonthYear(null)).toBe("Unavailable");
    expect(formatMonthYear("2027-13-01")).toBe("Unavailable");
  });
});

describe("monthsBetween", () => {
  it("computes extension months", () => {
    expect(monthsBetween("2025-06-30", "2027-12-31")).toBe(30);
    expect(monthsBetween("2025-06-30", "2025-07-01")).toBe(1);
    expect(monthsBetween("2026-06-30", "2027-02-28")).toBe(8);
    expect(monthsBetween(null, "2025-07-01")).toBeNull();
  });
});

describe("isValidReraId", () => {
  it("accepts legacy and new formats seen in the registry", () => {
    expect(isValidReraId("P51700012345")).toBe(true);
    expect(isValidReraId("PR1240002501057")).toBe(true);
    expect(isValidReraId("PM1240002501772")).toBe(true);
    expect(isValidReraId("PC1010002500809")).toBe(true);
    expect(isValidReraId("PP1010002500809")).toBe(true);
  });
  it("rejects malformed ids", () => {
    expect(isValidReraId("P5170001234")).toBe(false);
    expect(isValidReraId("PX1240002501057")).toBe(false);
    expect(isValidReraId("")).toBe(false);
  });
});

import { displayName } from "./format";
describe("displayName", () => {
  it("title-cases all-caps registry names, keeping acronyms", () => {
    expect(displayName("SHETH DEVELOPERS PRIVATE LIMITED")).toBe("Sheth Developers Private Limited");
    expect(displayName("RAMASHANKAR CHS LTD")).toBe("Ramashankar CHS LTD");
    expect(displayName("UNIQUE VISTAS MHADA BUILDING NO. 1,2,3")).toBe("Unique Vistas MHADA Building No. 1,2,3");
    expect(displayName("72 WEST")).toBe("72 West");
  });
  it("leaves mixed-case names untouched", () => {
    expect(displayName("Veena Smart Homes")).toBe("Veena Smart Homes");
    expect(displayName("Plot No.-1 Sector -39 Taloja")).toBe("Plot No.-1 Sector -39 Taloja");
  });
});
