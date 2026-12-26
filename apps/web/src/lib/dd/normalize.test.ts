import { describe, expect, it } from "vitest";
import {
  carpetAreaFlag, checkCoords, cleanText, distanceM, findRegistrationNo, inMmr, isMaskedAccount, isSensitivePath, landAreasAllEqualFlag, looksLikePersonName,
  nameKey, normalizeField, normalizeIfsc, normalizePincode, normalizeRegistrationNo, parkingTotalMismatch, parseDate, parseDateTime, parseInteger,
  parseNumber, parseParkingType, parseSqm, parseUnitType, parseYesNo, respondentsMismatch, sameName, sqmToSqft, SQM_TO_SQFT,
} from "./normalize";

describe("dates", () => {
  it("dd/mm/yyyy → ISO", () => {
    expect(parseDate("15/07/2017")).toBe("2017-07-15");
    expect(parseDate("6/06/2017")).toBe("2017-06-06");
    expect(parseDate("1-2-2020")).toBe("2020-02-01");
    expect(parseDate("31.12.2026")).toBe("2026-12-31");
    expect(parseDate("2024-02-29")).toBe("2024-02-29");
  });
  it("rejects impossible or partial dates and placeholders", () => {
    for (const v of ["31/02/2020", "00/01/2020", "15/13/2020", "2017", "", null, undefined, "NA", "null", "15/07/17"]) expect(parseDate(v)).toBeNull();
  });
  it("keeps the date part of upload timestamps and parses the time", () => {
    expect(parseDate("31/05/2017, 1:49 PM")).toBe("2017-05-31");
    expect(parseDateTime("31/05/2017, 1:49 PM")).toBe("2017-05-31 13:49:00");
    expect(parseDateTime("6/06/2017, 12:05 AM")).toBe("2017-06-06 00:05:00");
    expect(parseDateTime("6/06/2017")).toBe("2017-06-06 00:00:00");
  });
});

describe("numbers and areas", () => {
  it("parses plain numbers only", () => {
    expect(parseNumber("1,601.30")).toBe(1601.3);
    expect(parseNumber(" 49.1 ")).toBe(49.1);
    expect(parseNumber(7)).toBe(7);
    for (const v of ["12 and 14", "4A", "", "NA", "null", null, "1.2.3"]) expect(parseNumber(v)).toBeNull();
    expect(parseInteger("27")).toBe(27);
    expect(parseInteger("2.5")).toBeNull();
  });
  it("sqm → sqft with the exact factor, 2 dp, original kept", () => {
    expect(SQM_TO_SQFT).toBe(10.7639104167);
    expect(parseSqm("49.1")).toEqual({ original: "49.1", sqm: 49.1, sqft: 528.51 });
    expect(parseSqm("1601.3").sqft).toBe(17236.25);
    expect(parseSqm("1,000")).toEqual({ original: "1,000", sqm: 1000, sqft: 10763.91 });
    expect(parseSqm("NA")).toEqual({ original: "NA", sqm: null, sqft: null });
    expect(sqmToSqft(null)).toBeNull();
    expect(sqmToSqft(1)).toBe(10.76);
  });
});

describe("booleans", () => {
  it("Yes/No and friends", () => {
    expect(parseYesNo("Yes")).toBe(true);
    expect(parseYesNo(" no ")).toBe(false);
    expect(parseYesNo("Y")).toBe(true);
    expect(parseYesNo(false)).toBe(false);
    expect(parseYesNo("Maybe")).toBeNull();
    expect(parseYesNo("")).toBeNull();
    expect(parseYesNo(null)).toBeNull();
  });
});

describe("coordinates", () => {
  it("valid MMR point", () => {
    expect(checkCoords("19.188802300000000", "72.819704300000000")).toEqual({ ok: true, lat: 19.1888023, lng: 72.8197043 });
  });
  it("0,0, blanks, swapped and outside MMR are invalid", () => {
    expect(checkCoords("0.000000000000000", "0.000000000000000")).toMatchObject({ ok: false, reason: "zero" });
    expect(checkCoords("19.1", "0")).toMatchObject({ ok: false, reason: "zero" });
    expect(checkCoords("", "")).toMatchObject({ ok: false, reason: "missing" });
    expect(checkCoords(null, "72.8")).toMatchObject({ ok: false, reason: "missing" });
    expect(checkCoords("72.81", "19.18")).toMatchObject({ ok: false, reason: "swapped" });
    expect(checkCoords("18.52", "73.85")).toMatchObject({ ok: true }); // Pune edge is inside the coarse MMR envelope
    expect(checkCoords("21.14", "79.08")).toMatchObject({ ok: false, reason: "outside_mmr" }); // Nagpur
    expect(checkCoords("abc", "72.8")).toMatchObject({ ok: false, reason: "not_numeric" });
    expect(inMmr(19, 72.9)).toBe(true);
  });
  it("distance", () => {
    expect(Math.round(distanceM(19.0, 72.8, 19.01, 72.8))).toBe(1112);
  });
});

describe("registration numbers", () => {
  it("accepts P + 11 digits and P[RMCP] + 13 digits", () => {
    expect(normalizeRegistrationNo("P51800000373")).toBe("P51800000373");
    expect(normalizeRegistrationNo(" p518 0000 0373 ")).toBe("P51800000373");
    expect(normalizeRegistrationNo("PR1180002601256")).toBe("PR1180002601256");
    expect(normalizeRegistrationNo("PM1180002502849")).toBe("PM1180002502849");
    expect(normalizeRegistrationNo("P99000017606")).toBe("P99000017606");
  });
  it("rejects anything else", () => {
    for (const v of ["P5180000037", "P518000003731", "PX1180002601256", "PR118000260125", "A51800000373", "", null, "NA"]) expect(normalizeRegistrationNo(v)).toBeNull();
  });
  it("finds a registration number in OCR text", () => {
    expect(findRegistrationNo("Registration Number : P51800000373 Date 15/07/2017")).toBe("P51800000373");
    expect(findRegistrationNo("Project Registration No PR 1180002601256")).toBe("PR1180002601256");
    expect(findRegistrationNo("nothing here")).toBeNull();
  });
});

describe("identifiers and sensitive values", () => {
  it("IFSC format (mismatched captures both valid formats; flagged at consolidation)", () => {
    expect(normalizeIfsc("mahb0000164")).toEqual({ value: "MAHB0000164", valid: true });
    expect(normalizeIfsc("MHAB0000164")).toEqual({ value: "MHAB0000164", valid: true });
    expect(normalizeIfsc("MAHB000164")).toEqual({ value: "MAHB000164", valid: false });
  });
  it("pincode", () => {
    expect(normalizePincode("400 095")).toBe("400095");
    expect(normalizePincode("40009")).toBeNull();
  });
  it("account numbers are sensitive", () => {
    expect(isMaskedAccount("XXXXXXXX1234")).toBe(true);
    expect(isMaskedAccount("1234")).toBe(false);
    expect(isSensitivePath("bank.designatedCollectionAccount")).toBe(true);
    expect(isSensitivePath("bank.ifsc")).toBe(false);
    expect(normalizeField("bank.separateAccount", "XXXX5678")).toMatchObject({ value: null, sensitive: true });
  });
});

describe("units and parking", () => {
  it("unit types", () => {
    expect(parseUnitType("2 BHK")).toMatchObject({ bhk: 2, kind: "residential", raw: "2 BHK" });
    expect(parseUnitType("1BEDREFUGE")).toMatchObject({ bhk: 1, kind: "residential" });
    expect(parseUnitType("ONEANDHALF")).toMatchObject({ bhk: 1.5 });
    expect(parseUnitType("1 RK")).toMatchObject({ bhk: 0.5 });
    expect(parseUnitType("2BEDPENTHOUSE")).toMatchObject({ bhk: 2, kind: "residential" });
    expect(parseUnitType("Shop")).toMatchObject({ bhk: null, kind: "commercial" });
    expect(parseUnitType("Refuge")).toMatchObject({ bhk: null, kind: "other" });
    expect(parseUnitType(null)).toBeNull();
  });
  it("parking types", () => {
    expect(parseParkingType("Open Space")).toBe("open");
    expect(parseParkingType("Closed/Covered")).toBe("covered");
    expect(parseParkingType("Podiums / Upper Parking Floor")).toBe("podium");
    expect(parseParkingType("Stilt / Ground")).toBe("stilt");
    expect(parseParkingType("Basement")).toBe("basement");
    expect(parseParkingType("Stack Parking")).toBe("stack");
    expect(parseParkingType("Separate Building")).toBe("separate_building");
    expect(parseParkingType("Something")).toBe("other");
  });
  it("parking total vs type columns", () => {
    expect(parkingTotalMismatch({ twoWheeler: "0", fourWheeler: "141", vehicleBus: "0", visitor: "0", total: "141" })).toBeNull();
    expect(parkingTotalMismatch({ twoWheeler: "0", fourWheeler: "0", vehicleBus: "0", visitor: "0", total: "134" })).toEqual({ sum: 0, total: 134 });
    expect(parkingTotalMismatch({ twoWheeler: "2", fourWheeler: "3", total: "4" })).toEqual({ sum: 5, total: 4 });
    expect(parkingTotalMismatch({ twoWheeler: null, fourWheeler: "3", total: "4" })).toBeNull();
  });
});

describe("sanity checks flag but never drop", () => {
  it("carpet area range", () => {
    expect(carpetAreaFlag(0.09)?.code).toBe("carpet_area_too_small");
    expect(carpetAreaFlag(4)?.code).toBe("carpet_area_too_small");
    expect(carpetAreaFlag(2500)?.code).toBe("carpet_area_too_large");
    expect(carpetAreaFlag(49.1)).toBeNull();
    const n = normalizeField("units.rows[0].carpetAreaSqm", "0.09");
    expect(n.value).toBe("0.09");
    expect(n.flags[0].code).toBe("carpet_area_too_small");
  });
  it("identical land areas", () => {
    expect(landAreasAllEqualFlag({ approvedLayoutAreaSqm: "3501", projectLandAreaSqm: "3501", permissibleBuiltupSqm: "3501", sanctionedBuiltupSqm: "3501", rgOpenSpaceSqm: "3501" })?.code).toBe("land_areas_identical");
    expect(landAreasAllEqualFlag({ approvedLayoutAreaSqm: "1601.3", projectLandAreaSqm: "1601.3", permissibleBuiltupSqm: "4263.27", sanctionedBuiltupSqm: "4263.27" })).toBeNull();
  });
  it("planning authority that looks like a person", () => {
    expect(looksLikePersonName("Ramesh Kumar Patil")).toBe(true);
    expect(looksLikePersonName("SLUM REHABILATION AUTHORITY")).toBe(false);
    expect(looksLikePersonName("MCGM")).toBe(false);
    expect(looksLikePersonName("Others")).toBe(false);
    expect(looksLikePersonName("Thane Municipal Corporation")).toBe(false);
    expect(normalizeField("basic.planningAuthorityFullName", "Ramesh Patil").flags[0].code).toBe("authority_person_name");
  });
});

describe("names", () => {
  it("company name keys ignore case, punctuation, legal suffixes and plural S", () => {
    expect(nameKey("M/S. DOTOM REAL ESTATE")).toBe("DOTOM REAL ESTATE");
    expect(sameName("FAIRMONT CONSTRUCTION PVT LTD", "Fairmont Constructions Private Limited")).toBe(true);
    expect(sameName("sunteck Reality Limited", "SUNTECK REALTY LIMITED")).toBe(true);
    expect(sameName("FAIRMONT CONSTRUCTION", "FAIME MAKERS")).toBe(false);
    expect(sameName("", "")).toBe(false);
  });
  it("respondent mismatch", () => {
    expect(respondentsMismatch("FAIRMONT CONSTRUCTION PVT LTD", "FAIME MAKERS LLP")).toBe(true);
    expect(respondentsMismatch("Sunteck Realty Limited,DDPL Global Infrastructure Private Limited", "SUNTECK REALTY LIMITED")).toBe(false);
  });
});

describe("normalizeField", () => {
  it("routes by key", () => {
    expect(normalizeField("basic.registrationNumber", "P51800000373").value).toBe("P51800000373");
    expect(normalizeField("basic.registrationNumber", "XYZ").flags[0].code).toBe("registration_format");
    expect(normalizeField("basic.originalCompletion", "30/11/2018")).toMatchObject({ value: "2018-11-30", unit: "date" });
    expect(normalizeField("land.projectLandAreaSqm", "1601.3")).toMatchObject({ value: "1601.3", unit: "sqm" });
    expect(normalizeField("litigation.answer", "No").value).toBe("false");
    expect(normalizeField("financialEncumbrance.rows[0].securedAmount", "630000000")).toMatchObject({ value: "630000000", unit: "INR" });
    expect(normalizeField("address.latitude", "0.000000000000000")).toMatchObject({ value: null, flags: [{ code: "coordinate_zero" }] });
    expect(normalizeField("parking.buildings[0].rows[0].total", "4").value).toBe("4");
    expect(normalizeField("promoterDocuments.rows[0].uploadedAt", "31/05/2017, 1:49 PM").value).toBe("2017-05-31 13:49:00");
    expect(normalizeField("bank.ifsc", "MAHB0000164").value).toBe("MAHB0000164");
  });
  it('literal "null" normalizes to null; text is trimmed', () => {
    expect(normalizeField("financialEncumbrance.otherFinancialDocuments[0].fileName", "null").value).toBeNull();
    expect(normalizeField("basic.projectName", "  Sudarshan   Lands End ").value).toBe("Sudarshan Lands End");
    expect(cleanText("NA")).toBeNull();
  });
});
