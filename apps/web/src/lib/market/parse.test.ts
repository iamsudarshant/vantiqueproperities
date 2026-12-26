import { describe, expect, it } from "vitest";
import { areaToSqft, formatAreaRange, mergeConfigs, parseAreaSqft, parseConfigLabel, parseDay, parsePossession, parsePriceInr } from "./parse";

describe("parsePriceInr", () => {
  it.each([
    ["₹1.25 Cr", 12_500_000, null],
    ["85 L", 8_500_000, null],
    ["₹ 85.00 Lacs", 8_500_000, null],
    ["Rs. 1,25,00,000", 12_500_000, null],
    ["INR 2.48 Crore", 24_800_000, null],
    ["₹1.22 Cr - 1.52 Cr", 12_200_000, 15_200_000],
    ["₹ 1.22 Cr – ₹ 1.52 Cr All inc.", 12_200_000, 15_200_000],
    ["1.22 - 1.52 Cr", 12_200_000, 15_200_000],
    ["₹85 L to 1.2 Cr", 8_500_000, 12_000_000],
    ["₹2.48 Cr onwards", 24_800_000, null],
    ["Starting from ₹ 64.9 Lakhs*", 6_490_000, null],
    ["12200000", 12_200_000, null],
  ])("%s", (s, min, max) => {
    expect(parsePriceInr(s)).toEqual({ kind: "value", min, max });
  });

  it.each(["On request", "Price on Request", "price on request*", "Call for price", "POR"])("%s → on_request", (s) => {
    expect(parsePriceInr(s)).toEqual({ kind: "on_request" });
  });

  it.each([
    ["₹38,499 /sq ft", "per-sq-ft rate"],
    ["₹42,100 /sq.ft", "per-sq-ft rate"],
    ["₹1,65,000/mo", "monthly rent"],
    ["₹65,000 per month", "monthly rent"],
    ["₹30,000", "below ₹5 L, not a home price"],
    ["₹900 Cr", "above ₹500 Cr"],
    ["", "empty"],
    ["Coming soon", "no number"],
  ])("%s → null (%s)", (s) => {
    expect(parsePriceInr(s)).toBeNull();
  });

  it("drops an upper bound below the lower bound rather than guessing", () => {
    expect(parsePriceInr("₹1.5 Cr - 90 L")).toEqual({ kind: "value", min: 15_000_000, max: null });
  });

  it("collapses an equal range to a single value", () => {
    expect(parsePriceInr("₹85 L - 85 L")).toEqual({ kind: "value", min: 8_500_000, max: null });
  });
});

describe("parseAreaSqft", () => {
  it.each([
    ["450–520 sq ft", 450, 520, "sqft"],
    ["450 - 520 sqft", 450, 520, "sqft"],
    ["450 to 520 Sq.Ft.", 450, 520, "sqft"],
    ["1,558–1,617 ft²", 1558, 1617, "sqft"],
    ["411 sq. ft.", 411, null, "sqft"],
    ["Carpet: 411 sqft", 411, null, "sqft"],
    ["645 sq ft carpet", 645, null, "sqft"],
    ["1130 sq.ft carpet", 1130, null, "sqft"],
    ["984 square feet", 984, null, "sqft"],
  ])("%s", (s, min, max, unit) => {
    const r = parseAreaSqft(s)!;
    expect(r.minSqft).toBe(min);
    expect(r.maxSqft).toBe(max);
    expect(r.unit).toBe(unit);
  });

  it("converts square metres to sq ft", () => {
    expect(parseAreaSqft("41.8 sq m")).toMatchObject({ unit: "sqm", min: 41.8, minSqft: 450, maxSqft: null });
    expect(parseAreaSqft("41.80 – 48.31 sq.mt.")).toMatchObject({ unit: "sqm", minSqft: 450, maxSqft: 520 });
    expect(parseAreaSqft("38 m²")).toMatchObject({ unit: "sqm", minSqft: 409 });
    expect(parseAreaSqft("60 square metres")).toMatchObject({ unit: "sqm", minSqft: 646 });
  });

  it.each([
    ["450", "no unit"],
    ["2 BHK", "no area"],
    ["12 sq ft", "below 100 sq ft"],
    ["90,000 sq ft", "above 20,000 sq ft (a land parcel, not a flat)"],
    ["700 - 500 sq ft", "reversed range"],
    ["41 sq m to 450 sq ft", "mixed units"],
  ])("%s → null (%s)", (s) => {
    expect(parseAreaSqft(s)).toBeNull();
  });

  it("areaToSqft converts form input", () => {
    expect(areaToSqft("520", "sqft")).toBe(520);
    expect(areaToSqft("1,050", "sqft")).toBe(1050);
    expect(areaToSqft("48.31", "sqm")).toBe(520);
    expect(areaToSqft("", "sqft")).toBeNull();
    expect(areaToSqft("abc", "sqft")).toBeNull();
    expect(areaToSqft("5", "sqm")).toBeNull();
  });
});

describe("parseConfigLabel", () => {
  it.each([
    ["2BHK", "2 BHK", 2],
    ["2 bhk", "2 BHK", 2],
    ["1BHK Apartment", "1 BHK", 1],
    ["2.5 BHK", "2.5 BHK", 2.5],
    ["3 BHK Duplex", "3 BHK Duplex", 3],
    ["2 BHK With Deck", "2 BHK with Deck", 2],
    ["Infinity Tower 3 BHK", "3 BHK", 3],
    ["1 RK", "1 RK", 0.5],
    ["Studio", "Studio", 0.5],
  ])("%s → %s", (s, label, bedrooms) => {
    expect(parseConfigLabel(s)).toEqual({ label, bedrooms });
  });

  it.each(["Shop", "Office 2 BHK size", "Flr Premises", "Plot", "", "Penthouse"])("%s → null", (s) => {
    expect(parseConfigLabel(s)).toBeNull();
  });
});

describe("parsePossession / parseDay", () => {
  it.each([
    ["Dec 2027", "2027-12"],
    ["December 2027", "2027-12"],
    ["01 December 2027", "2027-12"],
    ["Possession Dec 2030", "2030-12"],
    ["2027-12-31", "2027-12"],
    ["12/2027", "2027-12"],
    ["Ready to move", "ready"],
  ])("%s → %s", (s, v) => {
    expect(parsePossession(s)).toBe(v);
  });
  it("returns null for vague text", () => {
    expect(parsePossession("soon")).toBeNull();
    expect(parsePossession("")).toBeNull();
  });
  it("parses day-precision dates", () => {
    expect(parseDay("as on 13 Nov 2026")).toBe("2026-11-13");
    expect(parseDay("2026-11-13")).toBe("2026-11-13");
    expect(parseDay("Nov 2026")).toBeNull();
  });
});

describe("mergeConfigs", () => {
  it("merges rows with the same label into one range and sorts by bedrooms", () => {
    const out = mergeConfigs([
      { label: "2 BHK", bedrooms: 2, carpetMinSqft: 575, carpetMaxSqft: null, priceMin: 11_300_000, priceMax: null },
      { label: "1 BHK", bedrooms: 1, carpetMinSqft: 411, carpetMaxSqft: null, priceMin: 8_500_000, priceMax: null },
      { label: "2 BHK", bedrooms: 2, carpetMinSqft: 710, carpetMaxSqft: null, priceMin: 15_200_000, priceMax: null },
    ]);
    expect(out).toEqual([
      { label: "1 BHK", bedrooms: 1, carpetMinSqft: 411, carpetMaxSqft: null, priceMin: 8_500_000, priceMax: null },
      { label: "2 BHK", bedrooms: 2, carpetMinSqft: 575, carpetMaxSqft: 710, priceMin: 11_300_000, priceMax: 15_200_000 },
    ]);
  });
  it("formats area ranges", () => {
    expect(formatAreaRange(450, 520)).toBe("450–520");
    expect(formatAreaRange(1558, null)).toBe("1,558");
    expect(formatAreaRange(null, null)).toBe("Unavailable");
  });
});
