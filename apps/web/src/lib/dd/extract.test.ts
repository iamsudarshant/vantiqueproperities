import { describe, expect, it } from "vitest";
import { consolidateAll, consolidateGroup, missingFields, type CaptureInput } from "./consolidate-core";
import { applyOverlay, flattenPayload, getPath, isInferredValue, parsePath, partyDirection, recaptureReason, toCapture, unreadableMatcher, type Payload } from "./extract";
import { classify, detectMahaReraPage, kindForExt, viewIdFromName } from "./classify";
import { docCategory, forumForCourt } from "./merge-pure";

const base = (over: Record<string, unknown> = {}): Payload => ({
  file: "maharerait.maharashtra.gov.in_public_project_view_1309.png", viewId: "1309",
  image: { kind: "screenshot", width: 1463, height: 5572, tilesRead: 6 },
  basic: { _tile: 0, registrationNumber: "P51800000373", registrationDate: "15/07/2017", projectStatus: "Completed", projectName: "Sudarshan Lands End",
    originalCompletion: "30/11/2018", revisedCompletion: "30/11/2019", planningAuthority: "Others" },
  land: { _tile: 0, ctsSurveyNo: "1447,1459,1460", approvedLayoutAreaSqm: "1601.3", projectLandAreaSqm: "1601.3", permissibleBuiltupSqm: "4263.27", sanctionedBuiltupSqm: "4263.27", rgOpenSpaceSqm: "1319.52" },
  address: { _tile: 1, pincode: "400095", district: "Mumbai Suburban", taluka: "Borivali", village: "Borivali", latitude: "19.188802300000000", longitude: "72.819704300000000" },
  promoter: { _tile: 1, type: "Company", name: "Jagjit estate & Devlopment Co. Pvt. Ltd" },
  directors: { _tile: 1, rows: [{ name: "Amrik Singh", designation: "Director" }] },
  landowners: { _tile: 1, typesChecked: ["Promoter"], rows: [] },
  litigation: { _tile: 2, answer: "No", rows: [] },
  buildings: { _tile: 3, rows: [{ name: "SUDARSHAN LANDS END", wing: "NA", sanctionedFloors: "27" }], total: "1" },
  units: { _tile: 3, rows: [{ building: "SUDARSHAN LANDS END", apartmentType: "1BEDREFUGE", carpetAreaSqm: "49.1", count: "1" }] },
  parking: { _tile: 3, buildings: [{ building: "SUDARSHAN LANDS END", rows: [{ type: "Open Space", twoWheeler: "0", fourWheeler: "0", vehicleBus: "0", visitor: "0", total: "1" }] }] },
  bank: { _tile: 4, name: null, ifsc: null, designatedCollectionAccount: "XXXXXXXX1234" },
  financialEncumbrance: { _tile: 4, answer: "No", rows: [] },
  complaints: { _tile: 5, rows: [] },
  appeals: { _tile: 5, rows: [] },
  unreadable: [{ field: "bank.name", tile: 4, reason: "covered by MahaRERA floating banner", candidate: "HDFC" }],
  otherObservations: [],
  ...over,
});

const cap = (p: Payload, fileId = 1, sha = `sha${fileId}`): CaptureInput => ({ fileId, file: `f${fileId}.png`, sha256: sha, extractionId: fileId, engine: "claude-session", payload: p });

describe("flattenPayload", () => {
  const rows = flattenPayload(base());
  const by = (p: string) => rows.find((r) => r.fieldPath === p)!;
  it("keeps verbatim originals and normalized values with tiles", () => {
    expect(by("basic.registrationDate")).toMatchObject({ original: "15/07/2017", normalized: "2017-07-15", tile: "0", status: "unverified", confidence: 0.85 });
    expect(by("land.projectLandAreaSqm")).toMatchObject({ original: "1601.3", normalized: "1601.3", unit: "sqm" });
    expect(by("units.rows[0].carpetAreaSqm")).toMatchObject({ tile: "3" });
  });
  it("unreadable fields → manual_review with the candidate as a note, never as a value", () => {
    expect(by("bank.name")).toMatchObject({ normalized: null, status: "manual_review", confidence: 0.1 });
    expect(by("bank.name").note).toMatch(/candidate \(not a value\): HDFC/);
  });
  it("bank account numbers are sensitive, L1 only", () => {
    expect(by("bank.designatedCollectionAccount")).toMatchObject({ sensitive: true, normalized: null, original: "XXXXXXXX1234" });
  });
  it("keeps unknown camelCase keys and empty sections", () => {
    const r = flattenPayload(base({ promoter: { _tile: 1, name: "X", gstinNumber: "27ACHPC1670P1ZD", cinNumber: null }, taskActivities: { _tile: 6, rows: [{ activity: "Lift", pct: "40" }] } }));
    expect(r.map((x) => x.fieldPath)).toEqual(expect.arrayContaining(["promoter.gstinNumber", "promoter.cinNumber", "taskActivities.rows[0].activity", "complaints.rows"]));
  });
  it("sanity flags → manual_review, value kept", () => {
    const r = flattenPayload(base({ units: { _tile: 3, rows: [{ building: "B", apartmentType: "1BHK", carpetAreaSqm: "0.09", count: "1" }] } }));
    expect(r.find((x) => x.fieldPath === "units.rows[0].carpetAreaSqm")).toMatchObject({ normalized: "0.09", status: "manual_review" });
  });
  it("inferred values (otherObservations) → low confidence, manual_review", () => {
    const r = flattenPayload(base({ otherObservations: ["Promoter type not labelled - 'Company' is inferred from layout."] }));
    expect(r.find((x) => x.fieldPath === "promoter.type")).toMatchObject({ status: "manual_review", confidence: 0.3 });
    expect(isInferredValue("WING A (inferred from units/parking)", [])).toBe(true);
    expect(isInferredValue("LNMUG0CF-10240239745", ["Encumbrance asset ID 'LNMUG0CF-10240239745': O vs 0 not fully certain"])).toBe(true);
  });
});

describe("unreadable matcher", () => {
  it("handles exact, ancestors and ranges", () => {
    const m = unreadableMatcher([{ field: "units.rows[0..1]", tile: 3, reason: "banner", candidate: null }, { field: "bank", tile: 4, reason: "banner", candidate: null }]);
    expect(m("units.rows[1].count")).not.toBeNull();
    expect(m("units.rows[2].count")).toBeNull();
    expect(m("bank.ifsc")).not.toBeNull();
    expect(m("units.rows[10].count")).toBeNull();
  });
});

describe("toCapture", () => {
  it("parses the 2017 layout and flags recapture for hidden rows", () => {
    const c = toCapture(base({ units: { _tile: 3, rows: [{ building: null, apartmentType: null, carpetAreaSqm: null, count: null }, { building: "B", apartmentType: "2BHK", carpetAreaSqm: "57.4", count: "16" }] },
      unreadable: [{ field: "units.rows[0]", tile: 3, reason: "covered by MahaRERA floating banner", candidate: "x" }] }));
    expect(c.registrationNo).toBe("P51800000373");
    expect(c.units.format).toBe("types");
    expect(c.units.rows).toHaveLength(1);
    expect(c.units.hiddenRows).toBe(1);
    expect(recaptureReason(c)).toMatch(/1 unit row\(s\) hidden/);
    expect(c.address.coords.ok).toBe(true);
  });
  it("accepts floor-type unit summaries with totals (no fabricated type)", () => {
    const c = toCapture(base({ units: { _tile: 3, format: "floor-type summary", rows: [{ building: "A", wing: "", floorType: "Habitable Floor", residential: "133", nonResidential: "7", total: "140" }], total: { residential: "133", nonResidential: "7", total: "140" } } }));
    expect(c.units.format).toBe("floor");
    expect(c.units.rows[0]).toMatchObject({ apartmentType: null, residential: 133, nonResidential: 7, total: 140 });
    expect(c.units.totals.total).toBe(140);
  });
  it("hidden unit rows with visible totals keep the totals", () => {
    const c = toCapture(base({ units: { _tile: 3, format: "floor-type summary", rows: [{ building: null, wing: null, floorType: null, residentialUnits: null }], total: { residentialUnits: "159", nonResidentialUnits: "2", totalApartmentsNR: "161" } } }));
    expect(c.units.hiddenRows).toBe(1);
    expect(c.units.totals).toEqual({ residential: 159, nonResidential: 2, total: 161 });
  });
  it("zero / blank coordinates are missing; missing revised date is 'not applicable'", () => {
    const c = toCapture(base({ address: { _tile: 1, latitude: "0.000000000000000", longitude: "0.000000000000000" }, basic: { _tile: 0, registrationNumber: "PR1180002601256", originalCompletion: "31/12/2028" } }));
    expect(c.address.coords).toMatchObject({ ok: false, reason: "zero" });
    expect(c.basic.revisedCompletionApplicable).toBe(false);
    expect(c.registrationNo).toBe("PR1180002601256");
  });
  it("encumbrance: hidden detail vs visibly empty", () => {
    const hidden = toCapture(base({ financialEncumbrance: { _tile: 4, answer: "Yes", rows: [] }, unreadable: [{ field: "financialEncumbrance.rows", tile: 4, reason: "banner", candidate: null }] }));
    expect(hidden.encumbrance.state).toBe("hidden");
    const empty = toCapture(base({ financialEncumbrance: { _tile: 4, answer: "Yes", rows: [] } }));
    expect(empty.encumbrance.state).toBe("empty");
  });
  it("internal inconsistencies are flagged", () => {
    const c = toCapture(base({
      litigation: { _tile: 2, answer: "Yes", rows: [{ courtName: "NO LITIGATION", caseNumber: "NA" }] },
      parking: { _tile: 3, buildings: [{ building: "A", rows: [{ type: "Closed/Covered", twoWheeler: "0", fourWheeler: "0", vehicleBus: "0", visitor: "0", total: "134" }] }] },
      ccNa: { _tile: 0, rows: [{ inNameOf: "Jagjit estat & Devlopment Co. Pvt. Ltd" }] },
    }));
    expect(c.flags.map((f) => f.code)).toEqual(expect.arrayContaining(["litigation_yes_no_cases", "parking_total_mismatch", "name_spelling"]));
    expect(c.litigation.cases).toEqual([]);
  });
  it("complaint direction: against, by promoter, regulator, ambiguous + promoter change", () => {
    const p = { name: "A S HIGHTECH LLP", cin: null, gstin: null };
    expect(partyDirection("Ravi Kumar", "A S Hightech LLP", p)).toBe("against_promoter");
    expect(partyDirection("A S HIGHTECH LLP", "Ravi Kumar", p)).toBe("by_promoter");
    expect(partyDirection("MahaRERA", "A S HIGHTECH LLP", p)).toBe("regulator");
    expect(partyDirection("Ravi", "Someone Else", p)).toBe("ambiguous");
    const c = toCapture(base({ promoter: { _tile: 1, name: "FAIME MAKERS PRIVATE LIMITED" }, complaints: { _tile: 5, rows: [{ complaintNo: "CC1", date: "01/12/2022", complainant: "X Y", respondent: "FAIRMONT CONSTRUCTION PVT LTD", status: "Order Approved" }] } }));
    expect(c.complaints.rows[0]).toMatchObject({ direction: "ambiguous", respondentIsOtherCompany: true, date: "2022-12-01" });
    expect(c.flags.map((f) => f.code)).toContain("promoter_change");
  });
});

describe("verification overlay", () => {
  it("paths, corrected / missing_from_json / not_present", () => {
    expect(parsePath("units.rows[5].building")).toEqual(["units", "rows", 5, "building"]);
    const p = base({ units: { _tile: 3, rows: [{ building: null, apartmentType: null }] } });
    const o = applyOverlay(p, [
      { field_path: "units.rows[0].building", observed: "Wing Q", verdict: "missing_from_json" },
      { field_path: "promoter.type", observed: null, verdict: "not_present" },
      { field_path: "basic.projectName", observed: "Sudarshan Lands End II", verdict: "corrected" },
      { field_path: "units.rows.length", observed: "1", verdict: "confirmed" },
      { field_path: "units.rows[9].building", observed: "Z", verdict: "missing_from_json" },
    ]);
    expect(getPath(o, "units.rows[0].building")).toBe("Wing Q");
    expect(getPath(o, "promoter.type")).toBeNull();
    expect(getPath(o, "basic.projectName")).toBe("Sudarshan Lands End II");
    expect(getPath(o, "units.rows[9]")).toBeUndefined(); // never creates rows
    expect(getPath(p, "promoter.type")).toBe("Company"); // original untouched
  });
});

describe("consolidation", () => {
  it("groups only by registration number; exact duplicates collapse", () => {
    const a = cap(base(), 1, "same"), b = cap(base(), 2, "same"), c = cap(base({ basic: { _tile: 0, registrationNumber: "P51800000374", projectName: "Sudarshan Lands End" } }), 3);
    const r = consolidateAll([a, b, c]);
    expect(r.projects.map((p) => p.registrationNo).sort()).toEqual(["P51800000373", "P51800000374"]);
    expect(r.projects.find((p) => p.registrationNo === "P51800000373")!.captures).toHaveLength(1);
    const noReg = consolidateAll([cap(base({ basic: { _tile: 0, projectName: "X" } }), 9)]);
    expect(noReg.noRegistration).toHaveLength(1);
    expect(noReg.projects).toHaveLength(0);
  });
  it("complementary captures are not conflicts; legible section wins with its provenance", () => {
    const hidden = base({ financialEncumbrance: { _tile: 4, answer: "Yes", rows: [] }, unreadable: [{ field: "financialEncumbrance.rows", tile: 4, reason: "banner", candidate: null }] });
    const legible = base({ financialEncumbrance: { _tile: 5, answer: "Yes", rows: [{ lender: "ADITYA BIRLA", securedAmount: "750000000", availableInCersai: "Yes" }] }, unreadable: [] });
    const r = consolidateGroup("P51800000373", [cap(hidden, 1), cap(legible, 2)]);
    expect(r.conflicts).toEqual([]);
    expect(r.capture.encumbrance.rows).toHaveLength(1);
    expect(r.sectionSource.financialEncumbrance).toMatchObject({ fileId: 2, tile: 5 });
  });
  it("differing legible values are conflicts and keep both values", () => {
    const r = consolidateGroup("P51800000373", [cap(base(), 1), cap(base({ bank: { _tile: 4, name: "MAHA BANK", ifsc: "MAHB0000164" }, unreadable: [] }), 2), cap(base({ bank: { _tile: 4, name: "MAHA BANK", ifsc: "MHAB0000164" }, unreadable: [] }), 3)]);
    const ifsc = r.conflicts.find((c) => c.field === "bank.ifsc")!;
    expect(ifsc.values.map((v) => v.original).sort()).toEqual(["MAHB0000164", "MHAB0000164"]);
  });
  it("shared coordinates across registrations are suspect", () => {
    const r = consolidateAll([cap(base(), 1), cap(base({ basic: { _tile: 0, registrationNumber: "P51800002085" } }), 2)]);
    expect([...r.shared.values()][0]).toEqual(["P51800000373", "P51800002085"]);
    expect(r.projects.every((p) => p.sharedCoordinate)).toBe(true);
  });
  it("missing fields: unreadable vs not on page vs blank", () => {
    const m = missingFields(base({ address: { _tile: 1, pincode: "400095", latitude: "", longitude: "" }, unreadable: [{ field: "address.district", tile: 1, reason: "banner", candidate: null }] }));
    expect(m).toEqual(expect.arrayContaining([
      { field: "address.district", state: "unreadable" }, { field: "address.village", state: "not_on_page" }, { field: "address.latitude", state: "blank" },
    ]));
    expect(m.find((x) => x.field === "basic.revisedCompletion" as string)).toBeUndefined();
  });
});

describe("classification and mapping", () => {
  it("content-based MahaRERA page detection", () => {
    const text = "Project Details Registration Number : P51800000373 Date of Registration : 15/07/2017 Project Status Planning Authority Land Area Promoter Details Building Details Parking Litigation";
    expect(detectMahaReraPage(text)).toMatchObject({ isPage: true, registrationNo: "P51800000373" });
    expect(classify("image", text)).toBe("maharera_project_page");
    expect(classify("image", "holiday photo")).toBe("other_image");
    expect(classify("image", null)).toBe("image_unclassified");
    expect(classify("archive", null)).toBe("archive_listed_only");
    expect(kindForExt(".PNG")).toBe("image");
    expect(viewIdFromName("maharerait…_project_view_35069 (1).png")).toBe("35069");
  });
  it("document categories and court forums", () => {
    expect(docCategory("promoterDocuments", "Legal Title report", null)).toBe("title_report");
    expect(docCategory("technicalDocuments", "Building Plan Approval", null)).toBe("sanctioned_plan");
    expect(docCategory("technicalDocuments", "Layout Approval", null)).toBe("layout_plan");
    expect(docCategory("technicalDocuments", "Commencement Certificate", null)).toBe("cc");
    expect(docCategory("proformaAllotment", null, null)).toBe("other");
    expect(forumForCourt("NCLT")).toBe("nclt");
    expect(forumForCourt("High Court of Judicature at Bombay")).toBe("high_court");
    expect(forumForCourt("CITY CIVIL COURT DINDOSHI")).toBe("ecourts_district");
  });
});
