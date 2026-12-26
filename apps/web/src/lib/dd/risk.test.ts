import { describe, expect, it } from "vitest";
import {
  assess, bandFor, capAtHold, CATEGORIES, emptyInputs, evaluateSignals, inputsHash, insolvencyOf, isOpenStatus, publicRiskView, scoreCategory, verdictFor,
  type Finding, type RiskInputs,
} from "./risk";

const ASOF = "2026-11-18";

/** Everything known and clean. */
function clean(): RiskInputs {
  const i = emptyInputs("P51800000373", ASOF);
  i.registration = { status: "ongoing", pageStatus: "Active", extensionCount: 0, extensionInferred: false };
  i.land = { landownerTypes: ["Promoter"], thirdPartyLandowner: false, titleReportPresent: true, ctsPresent: true, conveyanceDone: false, ownershipConflicts: 0, promoterChange: false };
  i.legal = { litigationDeclared: false, litigationCases: 0, openLitigationCases: 0, complaintsAgainst: 0, complaintsAgainstOpen: 0, complaintsByPromoter: 0, complaintsAmbiguous: 0, appealsAgainst: 0, regulatoryActions: 0, legalRecords: [], unresolvedConflicts: 0 };
  i.promoter = { insolvencyScreened: true, openCharges: 0, otherProjectsTotal: 4, otherProjectsLapsed: 0 };
  i.approvals = { ccRows: 1, ccWithDetails: 1, layoutApproval: true, buildingPlanApproval: true };
  i.construction = { originalCompletion: "2028-12-31", revisedCompletion: null, revisedApplicable: false, completed: false };
  i.encumbrance = { declared: false, detailState: "empty", rows: 0, notInCersai: 0, promoterChargesOpen: 0 };
  i.buildings = { buildingRows: 1, unitRows: 6, unitsTotal: 74, parkingRows: 2, parkingTotal: 80, hiddenRows: 0, unitTotalsConsistent: true };
  i.location = { status: "verified", sharedCoordinate: false, crz: false, flood: false };
  i.citations = { basic: [{ kind: "file", fileId: 1, file: "x.png", tile: 0 }] };
  i.findings = [finding({ id: 99, findingType: "court_search", title: "eCourts / Bombay HC / NCLT search: no cases" })];
  return i;
}

function finding(f: Partial<Finding>): Finding {
  return { id: 1, title: "t", nature: "informational", severity: "info", adverse: false, reviewStatus: "accepted", findingType: "court_case", sourceUrl: "https://example.org/x", sourceName: "Example", ...f };
}

describe("supervisor caps (2026-11-18)", () => {
  it("BUY needs a recorded court-record search", () => {
    const i = clean();
    i.findings = [];
    const r = assess(i);
    expect(r.verdict).toBe("BUY WITH CAUTION");
    expect(r.verdictReasons.join(" ")).toMatch(/court-record search/);
  });
  it("BUY needs MCA charges captured", () => {
    const i = clean();
    i.promoter.openCharges = null;
    expect(assess(i).verdict).toBe("BUY WITH CAUTION");
  });
  it("a lapsed registration caps the verdict at HOLD even when the weighted mean is low", () => {
    const i = clean();
    i.registration.pageStatus = "Lapsed";
    const r = assess(i);
    expect(r.totalScore).toBeLessThan(40);
    expect(r.verdict).toBe("HOLD");
  });
  it("a passed completion deadline caps the verdict at HOLD", () => {
    const i = clean();
    i.construction = { originalCompletion: "2024-12-31", revisedCompletion: null, revisedApplicable: false, completed: false };
    expect(assess(i).verdict).toBe("HOLD");
  });
  it("a High legal category with unreviewed declared cases is at best HOLD; reviewing them lifts the cap", () => {
    const i = clean();
    i.legal = { ...i.legal, litigationDeclared: true, litigationCases: 5, complaintsAgainst: 15, appealsAgainst: 1, regulatoryActions: 2, unreviewedLegal: 20 };
    const r = assess(i);
    expect(r.categories.find((c) => c.key === "legal")!.score).toBeGreaterThanOrEqual(40);
    expect(r.verdict).toBe("HOLD");
    expect(r.verdictReasons.join(" ")).toMatch(/not yet reviewed/);
    i.legal.unreviewedLegal = 0;
    expect(assess(i).verdict).not.toBe("HOLD");
  });
  it("an ongoing, unreviewed court case is at best HOLD even when the legal category is below High", () => {
    const i = clean();
    i.legal = { ...i.legal, litigationDeclared: true, litigationCases: 1, openLitigationCases: 1, unreviewedLegal: 1 };
    expect(assess(i).verdict).toBe("HOLD");
  });
  it("screened-clean legal records without a manual court search are only half covered", () => {
    const sig = evaluateSignals(clean()).find((s) => s.id === "legal_records")!;
    expect(sig.coverage).toBe(0.5);
  });
});

describe("tables", () => {
  it("bands", () => {
    expect([0, 19.99, 20, 39.99, 40, 59.99, 60, 79.99, 80, 100].map(bandFor)).toEqual(["Low", "Low", "Moderate", "Moderate", "High", "High", "Very High", "Very High", "Critical", "Critical"]);
  });
  it("verdict table", () => {
    expect(verdictFor(10, 0.7)).toBe("BUY");
    expect(verdictFor(10, 0.69)).toBe("BUY WITH CAUTION");
    expect(verdictFor(39.9, 0.5)).toBe("BUY WITH CAUTION");
    expect(verdictFor(10, 0.49)).toBe("HOLD");
    expect(verdictFor(45, 0.9)).toBe("HOLD");
    expect(verdictFor(59.9, 1)).toBe("HOLD");
    expect(verdictFor(60, 1)).toBe("DO NOT BUY");
    expect(verdictFor(60, 0.1)).toBe("DO NOT BUY");
  });
  it("cap at HOLD never improves DO NOT BUY", () => {
    expect(capAtHold("BUY")).toBe("HOLD");
    expect(capAtHold("BUY WITH CAUTION")).toBe("HOLD");
    expect(capAtHold("HOLD")).toBe("HOLD");
    expect(capAtHold("DO NOT BUY")).toBe("DO NOT BUY");
  });
  it("weights sum to 1", () => {
    expect(CATEGORIES.reduce((a, c) => a + c.weight, 0)).toBeCloseTo(1, 10);
  });
});

describe("missing data is never Low", () => {
  it("nothing known → every category 50, coverage 0, HOLD", () => {
    const r = assess(emptyInputs("P51800000373", ASOF));
    for (const c of r.categories) {
      expect(c.score).toBe(50);
      expect(c.coverage).toBe(0);
      expect(c.band).toBe("High");
    }
    expect(r.totalScore).toBe(50);
    expect(r.coverage).toBe(0);
    expect(r.band).toBe("High");
    expect(r.verdict).toBe("HOLD");
  });
  it("an unknown category scores 50 while others are clean, and lowers coverage", () => {
    const i = clean();
    i.encumbrance = emptyInputs("x", ASOF).encumbrance;
    const r = assess(i);
    const enc = r.categories.find((c) => c.key === "encumbrance")!;
    expect(enc.score).toBe(50);
    expect(enc.coverage).toBe(0);
    expect(r.coverage).toBeLessThan(assess(clean()).coverage);
  });
  it("an unknown signal counts as 50, not 0", () => {
    const i = clean();
    i.land.titleReportPresent = null;
    const land = assess(i).categories.find((c) => c.key === "land_title")!;
    expect(land.score).toBeGreaterThan(assess(clean()).categories.find((c) => c.key === "land_title")!.score);
    expect(land.coverage).toBeLessThan(1);
  });
  it("a single-category view of no signals is 50", () => {
    expect(scoreCategory("location", []).score).toBe(50);
  });
  it("no combination of unknowns produces a Low band for that category", () => {
    for (const c of assess(emptyInputs("x", ASOF)).categories) expect(c.band).not.toBe("Low");
  });
});

describe("clean project", () => {
  it("is Low, high coverage, BUY, with positives and citations", () => {
    const r = assess(clean());
    expect(r.band).toBe("Low");
    expect(r.coverage).toBeGreaterThanOrEqual(0.7);
    expect(r.verdict).toBe("BUY");
    expect(r.dealBreakers).toEqual([]);
    expect(r.positives.length).toBeGreaterThan(5);
    expect(r.positives.find((p) => p.signalId === "registration_status")?.citations[0]).toMatchObject({ kind: "file", tile: 0 });
  });
});

describe("deal-breakers → DO NOT BUY", () => {
  it("promoter CIRP", () => {
    const i = clean();
    i.legal.legalRecords = [{ forum: "ibbi", caseType: "CIRP public announcement", caseNo: "x", status: null, sourceUrl: "https://ibbi.gov.in/x", insolvency: "cirp" }];
    const r = assess(i);
    expect(r.verdict).toBe("DO NOT BUY");
    expect(r.dealBreakers.map((d) => d.signalId)).toContain("insolvency");
  });
  it("promoter liquidation", () => {
    const i = clean();
    i.legal.legalRecords = [{ forum: "nclt", caseType: "Liquidation order", caseNo: "y", status: null, sourceUrl: null, insolvency: "liquidation" }];
    expect(assess(i).verdict).toBe("DO NOT BUY");
  });
  it("registration revoked", () => {
    const i = clean();
    i.registration.pageStatus = "Registration Revoked";
    const r = assess(i);
    expect(r.verdict).toBe("DO NOT BUY");
    expect(r.dealBreakers[0].signalId).toBe("registration_status");
  });
  it("deregistered registry status", () => {
    const i = clean();
    i.registration.pageStatus = null;
    i.registration.status = "deregistered";
    expect(assess(i).verdict).toBe("DO NOT BUY");
  });
  it('encumbrance "Yes" with a visibly empty detail table', () => {
    const i = clean();
    i.encumbrance = { declared: true, detailState: "empty", rows: 0, notInCersai: 0, promoterChargesOpen: 0 };
    const r = assess(i);
    expect(r.verdict).toBe("DO NOT BUY");
    expect(r.dealBreakers.map((d) => d.signalId)).toEqual(["encumbrance"]);
  });
  it("established adverse court finding (accepted)", () => {
    const i = clean();
    i.findings = [finding({ nature: "established", adverse: true, title: "Decree against promoter", severity: "critical" })];
    const r = assess(i);
    expect(r.verdict).toBe("DO NOT BUY");
    expect(r.dealBreakers[0].citations[0]).toMatchObject({ kind: "url", url: "https://example.org/x" });
  });
  it("an established adverse finding that is still pending review is not a deal-breaker but caps at HOLD", () => {
    const i = clean();
    i.findings = [finding({ nature: "established", adverse: true, reviewStatus: "pending", severity: "critical" })];
    const r = assess(i);
    expect(r.dealBreakers).toEqual([]);
    expect(r.verdict).toBe("HOLD");
  });
});

describe("caps and non-deal-breakers", () => {
  it("encumbrance detail hidden by the banner → high but uncertain, HOLD at best, recapture action", () => {
    const i = clean();
    i.encumbrance = { declared: true, detailState: "hidden", rows: null, notInCersai: null, promoterChargesOpen: 0 };
    const r = assess(i);
    expect(r.dealBreakers).toEqual([]);
    expect(r.verdict).toBe("HOLD");
    const enc = r.categories.find((c) => c.key === "encumbrance")!;
    expect(enc.score).toBeGreaterThanOrEqual(40);
    expect(enc.coverage).toBeLessThan(1);
    expect(r.buyerActions.join(" ")).toMatch(/lender\/charge details; recapture/);
  });
  it("encumbrance with readable rows is a financial risk, not a deal-breaker", () => {
    const i = clean();
    i.encumbrance = { declared: true, detailState: "present", rows: 1, notInCersai: 1, promoterChargesOpen: 0 };
    const r = assess(i);
    expect(r.dealBreakers).toEqual([]);
    expect(r.financialRisks.map((f) => f.signalId)).toContain("encumbrance");
  });
  it("lapsed registration floors the category but is not a deal-breaker", () => {
    const i = clean();
    i.registration.pageStatus = "Lapsed";
    const r = assess(i);
    expect(r.dealBreakers).toEqual([]);
    expect(r.categories.find((c) => c.key === "regulatory")!.score).toBeGreaterThanOrEqual(70);
  });
  it("complaints filed by the promoter are only a small dispute-volume signal", () => {
    const i = clean();
    i.legal.complaintsByPromoter = 21;
    const r = assess(i);
    const s = evaluateSignals(i).find((x) => x.id === "dispute_volume")!;
    expect(s.risk).toBeLessThanOrEqual(30);
    expect(r.dealBreakers).toEqual([]);
    expect(r.legalRisks.map((l) => l.signalId)).not.toContain("dispute_volume");
  });
  it("complaints against the promoter raise legal risk", () => {
    const i = clean();
    i.legal.complaintsAgainst = 6;
    i.legal.complaintsAgainstOpen = 2;
    const r = assess(i);
    expect(r.legalRisks.map((l) => l.signalId)).toContain("complaints_against");
    expect(r.categories.find((c) => c.key === "legal")!.score).toBeGreaterThan(assess(clean()).categories.find((c) => c.key === "legal")!.score);
  });
  it("promoter change is informational + manual review, never a deal-breaker", () => {
    const i = clean();
    i.land.promoterChange = true;
    const r = assess(i);
    expect(r.dealBreakers).toEqual([]);
    expect(r.manualReview.map((m) => m.signalId)).toContain("promoter_change");
  });
  it("no revised completion date is 'not applicable' (no delay), not missing", () => {
    const s = evaluateSignals(clean()).find((x) => x.id === "delay")!;
    expect(s.known).toBe(true);
    expect(s.risk).toBe(0);
  });
  it("completion deadline passed while not completed", () => {
    const i = clean();
    i.construction = { originalCompletion: "2020-01-31", revisedCompletion: "2022-01-31", revisedApplicable: true, completed: false };
    const sig = evaluateSignals(i);
    expect(sig.find((x) => x.id === "deadline_passed")!.risk).toBe(90);
    expect(sig.find((x) => x.id === "delay")!.risk).toBe(70);
    expect(assess(i).categories.find((c) => c.key === "construction")!.score).toBeGreaterThanOrEqual(70);
  });
  it("hidden unit rows give partial coverage", () => {
    const i = clean();
    i.buildings.hiddenRows = 3;
    const c = assess(i).categories.find((x) => x.key === "building_units")!;
    expect(c.coverage).toBeLessThan(1);
  });
  it("zero parking for > 20 units", () => {
    const i = clean();
    i.buildings.parkingTotal = 0;
    expect(evaluateSignals(i).find((x) => x.id === "zero_parking")!.risk).toBe(70);
  });
  it("shared coordinates are suspect", () => {
    const i = clean();
    i.location.sharedCoordinate = true;
    expect(assess(i).manualReview.map((m) => m.signalId)).toContain("coordinates");
  });
  it("low coverage → HOLD even when what is known is clean", () => {
    const i = emptyInputs("x", ASOF);
    i.registration.pageStatus = "Active";
    i.legal.litigationDeclared = false;
    expect(assess(i).verdict).toBe("HOLD");
  });
});

describe("report content", () => {
  it("lists missing documents, ranked risks, buyer actions", () => {
    const i = clean();
    i.land.titleReportPresent = false;
    i.approvals.buildingPlanApproval = false;
    i.legal.litigationDeclared = true;
    i.legal.litigationCases = 3;
    const r = assess(i);
    expect(r.missingDocuments.map((m) => m.document)).toEqual(expect.arrayContaining(["Legal Title Report", "Building plan approval"]));
    expect(r.rankedRisks.length).toBeGreaterThanOrEqual(3);
    expect(r.rankedRisks[0].risk).toBeGreaterThanOrEqual(40);
    expect(r.buyerActions.length).toBeGreaterThan(0);
  });
  it("public view has no verdict wording", () => {
    const v = publicRiskView(assess(clean()));
    expect(JSON.stringify(v)).not.toMatch(/BUY|HOLD|verdict/);
    expect(v.categories).toHaveLength(8);
  });
});

describe("helpers", () => {
  it("insolvency classification", () => {
    expect(insolvencyOf({ forum: "ibbi", caseType: "CIRP public announcement", status: null })).toBe("cirp");
    expect(insolvencyOf({ forum: "ibbi", caseType: "Liquidation public announcement", status: null })).toBe("liquidation");
    expect(insolvencyOf({ forum: "nclt", caseType: "Admission - Final Order", status: null })).toBe("cirp");
    expect(insolvencyOf({ forum: "nclt", caseType: "Admission", status: "Withdrawn" })).toBeNull();
    expect(insolvencyOf({ forum: "high_court", caseType: "Liquidation", status: null })).toBeNull();
  });
  it("open status", () => {
    expect(isOpenStatus("Hearing Scheduled")).toBe(true);
    expect(isOpenStatus("Order Approved")).toBe(false);
    expect(isOpenStatus(null)).toBe(false);
  });
  it("inputs hash is stable across days unless the deadline crosses", () => {
    const a = clean(), b = clean();
    b.asOf = "2026-12-01";
    expect(inputsHash(a)).toBe(inputsHash(b));
    const c = clean();
    c.asOf = "2029-01-02";
    expect(inputsHash(c)).not.toBe(inputsHash(a));
    const d = clean();
    d.legal.complaintsAgainst = 1;
    expect(inputsHash(d)).not.toBe(inputsHash(a));
  });
  it("deterministic", () => {
    expect(assess(clean())).toEqual(assess(clean()));
  });
});
