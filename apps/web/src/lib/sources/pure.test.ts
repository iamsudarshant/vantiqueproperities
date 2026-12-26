import { describe, expect, it } from "vitest";
import { parseDate, parseMonth, parseNumber, parseReraId, splitList } from "./csv";
import { bboxAround, haversineM, parseLinesWkt, pointToLineM } from "./geo-math";
import { locationFlags, osmPoiFromElement, poiName } from "./location-rules";
import { compareListing, configKey } from "./market-compare";
import { prepareLitigationRows, prepareListingRows, prepareReadyReckonerRows } from "./parsers";

describe("csv value parsing", () => {
  it("parses ISO and day-first dates", () => {
    expect(parseDate("2026-01-31")).toBe("2026-01-31");
    expect(parseDate("31/01/2026")).toBe("2026-01-31");
    expect(parseDate("31.1.2026")).toBe("2026-01-31");
    expect(parseDate("31/02/2026")).toBeUndefined();
    expect(parseDate("")).toBeNull();
  });
  it("parses possession months", () => {
    expect(parseMonth("Dec 2027")).toBe("2027-12");
    expect(parseMonth("September, 2027")).toBe("2027-09");
    expect(parseMonth("12/2027")).toBe("2027-12");
    expect(parseMonth("2027-06-30")).toBe("2027-06");
    expect(parseMonth("ready to move")).toBeNull();
  });
  it("parses numbers, RERA ids and lists", () => {
    expect(parseNumber("₹1,25,00,000")).toBe(12500000);
    expect(parseNumber("abc")).toBeUndefined();
    expect(parseReraId(" p51800046272 ")).toBe("P51800046272");
    expect(parseReraId("X1")).toBeUndefined();
    expect(splitList("Gym | Pool; gym;Clubhouse")).toEqual(["Gym", "Pool", "Clubhouse"]);
  });
});

describe("litigation CSV", () => {
  it("validates rows, ignores judgment text columns", () => {
    const csv = [
      "Forum,Case No,Filing Date,Parties,Status,Next Date,Source URL,RERA ID,Promoter Legal Name,Judgment Text",
      "MahaRERA complaint,CC006000000012345,15/03/2025,Buyer v Promoter,Pending,2026-12-01,https://maharera.maharashtra.gov.in/x,P51800046272,,long text",
      "Supreme Court,1/2025,,,,,,,ABC Ltd,",
      "high court,WP 12/2025,2025-02-30,,,,,,ABC Ltd,",
      "nclt,CP 1/2025,,,,,ftp://x,,ABC Ltd,",
      "nclt,CP 2/2025,,,,,,,,",
    ].join("\n");
    const r = prepareLitigationRows(csv);
    expect(r.ignoredColumns).toEqual(["judgment_text"]);
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0]).toMatchObject({ forum: "maharera_complaint", caseNo: "CC006000000012345", filingDate: "2025-03-15", reraId: "P51800046272" });
    expect(r.rows[0]).not.toHaveProperty("judgment_text");
    expect(r.errors.map((e) => e.rowNum)).toEqual([3, 4, 5, 6]);
  });
  it("rejects a file without a matching column", () => {
    expect(() => prepareLitigationRows("forum,case_no\nnclt,1")).toThrow(/rera_id or promoter_legal_name/);
  });
});

describe("listing feed CSV", () => {
  it("validates rows", () => {
    const csv = [
      "portal,listing_url,rera_no,config_label,carpet_sqft_claimed,price_min,price_max,price_per_sqft,possession_claimed,amenities",
      "FeedCo,https://example.com/l/1,P51800046272,2 BHK,650,1.2e7,,,Dec 2026,Gym|Pool",
      "FeedCo,https://example.com/l/2,P51800046272,2 BHK,650,12000000,,,Dec 2026,Gym|Pool",
      "FeedCo,,BAD,1 BHK,,,,,,",
      "FeedCo,,P51800046272,1 BHK,10,,,,,",
    ].join("\n");
    const r = prepareListingRows(csv);
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0]).toMatchObject({ priceMin: 12000000, amenities: ["Gym", "Pool"], carpetSqftClaimed: 650 });
    expect(r.errors.map((e) => e.rowNum)).toEqual([2, 4, 5]);
  });
});

describe("ready reckoner CSV", () => {
  it("requires a source reference and a village or zone", () => {
    const csv = [
      "year,district,taluka,village,zone,rate_per_sqm,source_ref",
      "2025,Mumbai Suburban,Borivali,Goregaon,12/45,185000,ASR 2025-26 Mumbai Suburban p.112",
      "2025,Mumbai Suburban,,,,185000,ASR 2025-26",
      "2025,Mumbai Suburban,,Goregaon,,185000,",
    ].join("\n");
    const r = prepareReadyReckonerRows(csv);
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0]).toMatchObject({ year: 2025, village: "Goregaon", zone: "12/45", ratePerSqm: 185000 });
    expect(r.errors).toHaveLength(2);
  });
});

describe("market comparison (MahaRERA wins)", () => {
  it("canonicalises configuration labels", () => {
    expect(configKey("2 BHK Apartment")).toBe("2BHK");
    expect(configKey("2.5BHK")).toBe("2.5BHK");
    expect(configKey("1 R.K.")).toBe("1RK");
    expect(configKey("3 Bedroom")).toBe("3BHK");
    expect(configKey("Shop")).toBe("SHOP");
    expect(configKey("Penthouse")).toBeNull();
  });
  const rera = {
    reraId: "P51800046272",
    proposedCompletion: "2026-11-30",
    unitTypes: [
      { apartmentType: "1BHK", carpetAreaSqft: 430.56 },
      { apartmentType: "2BHK", carpetAreaSqft: 645.83 },
      { apartmentType: "2BHK", carpetAreaSqft: 700.0 },
    ],
  };
  it("accepts carpet area within 5% of the nearest RERA area", () => {
    expect(compareListing({ portal: "F", configLabel: "2 BHK", carpetSqftClaimed: 670, possessionClaimed: "Nov 2026" }, rera)).toEqual([]);
    expect(compareListing({ portal: "F", configLabel: "2 BHK", carpetSqftClaimed: 720, possessionClaimed: null }, rera)).toEqual([]);
  });
  it("flags carpet area off by more than 5%", () => {
    const c = compareListing({ portal: "F", configLabel: "1 BHK", carpetSqftClaimed: 480, possessionClaimed: null }, rera);
    expect(c).toHaveLength(1);
    expect(c[0]).toMatchObject({ kind: "carpet_area", field: "unit_type.carpet_area_sqft[1BHK]", reraValue: "430.56", listingValue: "480.00" });
  });
  it("flags a configuration missing from RERA", () => {
    const c = compareListing({ portal: "F", configLabel: "3 BHK", carpetSqftClaimed: 900, possessionClaimed: null }, rera);
    expect(c).toEqual([expect.objectContaining({ kind: "config_missing_in_rera", reraValue: "1BHK, 2BHK" })]);
  });
  it("flags a possession claim more than a month from RERA", () => {
    const c = compareListing({ portal: "F", configLabel: null, carpetSqftClaimed: null, possessionClaimed: "Jun 2026" }, rera);
    expect(c).toEqual([expect.objectContaining({ kind: "possession", reraValue: "2026-11-30" })]);
  });
  it("does not compare configurations when RERA has no unit types", () => {
    expect(compareListing({ portal: "F", configLabel: "3 BHK", carpetSqftClaimed: 900, possessionClaimed: null }, { ...rera, unitTypes: [] })).toEqual([]);
  });
});

describe("geo math", () => {
  it("haversine ≈ 1 km for 0.009° latitude", () => {
    expect(haversineM([72.84, 19.16], [72.84, 19.169])).toBeGreaterThan(995);
    expect(haversineM([72.84, 19.16], [72.84, 19.169])).toBeLessThan(1005);
  });
  it("point-to-line distance uses the perpendicular foot", () => {
    // Line along longitude 72.85, point 0.01° west at 19.12 → ~1.05 km.
    const d = pointToLineM([72.84, 19.12], [[72.85, 19.1], [72.85, 19.15]]);
    expect(d).toBeGreaterThan(1030);
    expect(d).toBeLessThan(1060);
    // Beyond the end point: distance to the end point.
    expect(pointToLineM([72.85, 19.2], [[72.85, 19.1], [72.85, 19.15]])).toBeCloseTo(haversineM([72.85, 19.2], [72.85, 19.15]), -1);
  });
  it("bbox contains the radius", () => {
    const b = bboxAround(19.16, 72.84, 2000);
    expect(haversineM([72.84, 19.16], [72.84, b.n])).toBeCloseTo(2000, -1);
    expect(haversineM([72.84, 19.16], [b.e, 19.16])).toBeGreaterThanOrEqual(1999);
  });
  it("parses WKT lines", () => {
    expect(parseLinesWkt("LINESTRING(72.85 19.1,72.86 19.15)")).toEqual([[[72.85, 19.1], [72.86, 19.15]]]);
    expect(parseLinesWkt("MULTILINESTRING((1 2,3 4),(5 6,7 8))")).toHaveLength(2);
  });
});

describe("location rules", () => {
  const thane = { id: 3, name: "Thane" }, msub = { id: 2, name: "Mumbai Suburban" };
  const polys = new Set([2, 3]);
  it("no flag when inside the stated and pincode districts", () => {
    expect(locationFlags({ reraDistrict: msub, pincode: "400062", pincodeDistrict: msub, containing: [msub], polygonDistrictIds: polys })).toEqual([]);
  });
  it("flags a point in another district", () => {
    const f = locationFlags({ reraDistrict: msub, pincode: "400062", pincodeDistrict: msub, containing: [thane], polygonDistrictIds: polys });
    expect(f).toEqual([expect.objectContaining({ check: "district", expected: "district Mumbai Suburban", found: "inside Thane" })]);
  });
  it("flags a pincode whose district disagrees", () => {
    const f = locationFlags({ reraDistrict: msub, pincode: "400601", pincodeDistrict: thane, containing: [msub], polygonDistrictIds: polys });
    expect(f).toEqual([expect.objectContaining({ check: "pincode", expectedSource: "pincode:400601" })]);
  });
  it("flags a point outside every boundary, and skips when no polygon is on file", () => {
    expect(locationFlags({ reraDistrict: msub, pincode: null, pincodeDistrict: null, containing: [], polygonDistrictIds: polys })[0].check).toBe("outside");
    expect(locationFlags({ reraDistrict: { id: 9, name: "Pune" }, pincode: null, pincodeDistrict: null, containing: [], polygonDistrictIds: polys })).toEqual([]);
  });
  it("maps Overpass elements to POIs", () => {
    expect(osmPoiFromElement({ type: "way", id: 5, center: { lat: 19.1, lon: 72.8 }, tags: { amenity: "school", name: "St. X" } })).toEqual({
      type: "school", name: "St. X", lat: 19.1, lng: 72.8, ref: "https://www.openstreetmap.org/way/5",
    });
    expect(osmPoiFromElement({ type: "node", id: 6, lat: 19.1, lon: 72.8, tags: { amenity: "bank", name: "B" } })).toBeNull();
    expect(poiName("Western Express Highway", "operational", "NH48")).toBe("Western Express Highway NH48");
    expect(poiName("Metro Line 2B", "under_construction")).toBe("Metro Line 2B (under construction)");
  });
});
