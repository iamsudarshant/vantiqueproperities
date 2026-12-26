import { describe, expect, it } from "vitest";
import { buildMatchIndex, CONFIDENCE, matchLitigation, parseForum, type DeveloperRef, type LitigationInput } from "./litigation-match";
import { addressesMatch, jaroWinkler, looksLikeOrganisation, normCompany } from "./similarity";

const SUSHANKU: DeveloperRef = {
  id: 1, legalName: "SUSHANKU REALTY PRIVATE LIMITED", cin: "U70100MH2015PTC123456",
  registeredAddress: "Office 4, Sushanku House, S V Road, Goregaon West, Mumbai 400062", promoterType: "company",
  directors: ["Akshat Ashok Gupta", "Ankush Ashok Gupta"],
};
const OTHER: DeveloperRef = { id: 2, legalName: "SHETH DEVELOPERS PRIVATE LIMITED", cin: null, registeredAddress: null, promoterType: "company", directors: [] };
const INDIVIDUAL: DeveloperRef = { id: 3, legalName: "RAMESH KUMAR PATIL", cin: null, registeredAddress: null, promoterType: "individual", directors: [] };
const index = buildMatchIndex(
  [{ reraId: "P51800046272", developerId: 1 }, { reraId: "P51800028086", developerId: 2 }],
  [SUSHANKU, OTHER, INDIVIDUAL],
);
const base: LitigationInput = { forum: "ecourts_district", reraId: null, promoterName: null, cin: null, address: null, parties: null };

describe("similarity", () => {
  it("computes Jaro-Winkler like the reference values", () => {
    expect(jaroWinkler("MARTHA", "MARHTA")).toBeCloseTo(0.961, 3);
    expect(jaroWinkler("DWAYNE", "DUANE")).toBeCloseTo(0.84, 2);
    expect(jaroWinkler("ABC", "ABC")).toBe(1);
    expect(jaroWinkler("", "ABC")).toBe(0);
  });
  it("normalises legal forms", () => {
    expect(normCompany("M/s. Sushanku Realty Pvt. Ltd.")).toBe("SUSHANKU REALTY PRIVATE LIMITED");
    expect(normCompany("A & B Developers L.L.P.")).toBe("A AND B DEVELOPERS LLP");
  });
  it("tells organisations from person names", () => {
    expect(looksLikeOrganisation(normCompany("Sushanku Realty Pvt Ltd"))).toBe(true);
    expect(looksLikeOrganisation(normCompany("Ankush Ashok Gupta"))).toBe(false);
  });
  it("matches addresses conservatively", () => {
    expect(addressesMatch("Sushanku House, S.V. Road, Goregaon (W), Mumbai - 400062, Office 4", SUSHANKU.registeredAddress)).toBe(true);
    expect(addressesMatch("Sushanku House, Goregaon West, Mumbai 400063", SUSHANKU.registeredAddress)).toBe(false);
    expect(addressesMatch("Mumbai", SUSHANKU.registeredAddress)).toBe(false);
  });
});

describe("parseForum", () => {
  it("maps common labels", () => {
    expect(parseForum("Bombay High Court")).toBe("high_court");
    expect(parseForum("NCDRC")).toBe("consumer_commission");
    expect(parseForum("MahaRERA complaint")).toBe("maharera_complaint");
    expect(parseForum("Supreme Court")).toBeNull();
  });
});

describe("matchLitigation confidence rules (spec Phase 4)", () => {
  it("MahaRERA complaint by RERA number → 1.0, accepted", () => {
    const m = matchLitigation({ ...base, forum: "maharera_complaint", reraId: "P51800046272" }, index);
    expect(m).toMatchObject({ matched: true, method: "rera_no", confidence: 1, reviewStatus: "accepted", reraId: "P51800046272", developerId: 1 });
  });
  it("a RERA number alone does not match a court case", () => {
    const m = matchLitigation({ ...base, forum: "high_court", reraId: "P51800046272" }, index);
    expect(m.matched).toBe(false);
  });
  it("exact CIN → 0.9", () => {
    const m = matchLitigation({ ...base, cin: "U70100MH2015PTC123456" }, index);
    expect(m).toMatchObject({ matched: true, method: "cin_or_name_address", confidence: CONFIDENCE.cin_or_name_address, reviewStatus: "accepted" });
  });
  it("exact legal name + matching address → 0.9", () => {
    const m = matchLitigation({ ...base, promoterName: "Sushanku Realty Pvt. Ltd.", address: "Office 4, Sushanku House, SV Road, Goregaon West, Mumbai 400062" }, index);
    expect(m).toMatchObject({ matched: true, method: "cin_or_name_address", confidence: 0.9, developerId: 1 });
  });
  it("exact legal name only → 0.7, accepted (not below the threshold)", () => {
    const m = matchLitigation({ ...base, promoterName: "SUSHANKU REALTY PRIVATE LIMITED" }, index);
    expect(m).toMatchObject({ matched: true, method: "legal_name", confidence: 0.7, reviewStatus: "accepted" });
  });
  it("links the project when the RERA ID belongs to the matched promoter", () => {
    const m = matchLitigation({ ...base, promoterName: "Sushanku Realty Pvt Ltd", reraId: "P51800046272" }, index);
    expect(m).toMatchObject({ matched: true, reraId: "P51800046272", developerId: 1 });
    const other = matchLitigation({ ...base, promoterName: "Sushanku Realty Pvt Ltd", reraId: "P51800028086" }, index);
    expect(other).toMatchObject({ matched: true, reraId: null, developerId: 1 });
  });
  it("fuzzy name ≥ 0.92 → 0.4, pending review", () => {
    const m = matchLitigation({ ...base, promoterName: "Sushanku Realtty Private Limited" }, index);
    expect(m).toMatchObject({ matched: true, method: "fuzzy_name", confidence: 0.4, reviewStatus: "pending", developerId: 1 });
  });
  it("dissimilar names do not match", () => {
    const m = matchLitigation({ ...base, promoterName: "Lodha Developers Limited" }, index);
    expect(m.matched).toBe(false);
  });
  it("never matches on a director's name alone", () => {
    const m = matchLitigation({ ...base, promoterName: "Ankush Ashok Gupta" }, index);
    expect(m.matched).toBe(false);
    if (!m.matched) expect(m.reason).toMatch(/person's name alone/);
  });
  it("uses director names only as corroboration next to the company", () => {
    const m = matchLitigation({ ...base, promoterName: "Sushanku Realty Pvt Ltd", parties: "Flat buyers v. Sushanku Realty Pvt Ltd and Ankush Ashok Gupta" }, index);
    expect(m).toMatchObject({ matched: true, confidence: 0.7 });
    if (m.matched) expect(m.notes.join(" ")).toMatch(/Ankush Ashok Gupta/);
  });
  it("caps individual promoters at 0.4 (a person's name)", () => {
    const m = matchLitigation({ ...base, promoterName: "Ramesh Kumar Patil" }, index);
    expect(m).toMatchObject({ matched: true, confidence: 0.4, reviewStatus: "pending" });
  });
});
