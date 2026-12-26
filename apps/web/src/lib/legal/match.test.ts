import { describe, expect, it } from "vitest";
import { buildDevIndex, looseCore, matchRecord, splitForm, type DevRef, type RecordRef } from "./match";
import { normalisePromoterName } from "@/lib/entities/normalise";

const dev = (id: number, legalName: string, opts: Partial<DevRef> = {}): DevRef => ({ id, legalName, cins: [], promoterType: null, ...opts });
const rec = (subjectName: string, cin: string | null = null, id = 1): RecordRef => ({ id, subjectName, nameKey: normalisePromoterName(subjectName).key, cin });

describe("splitForm / looseCore", () => {
  it("splits the legal form off the key", () => {
    expect(splitForm("ABCREALTYPRIVATELIMITED")).toEqual({ core: "ABCREALTY", form: "PVT" });
    expect(splitForm("ABCREALTYLIMITED")).toEqual({ core: "ABCREALTY", form: "LTD" });
    expect(splitForm("ABCREALTYLLP")).toEqual({ core: "ABCREALTY", form: "LLP" });
    expect(splitForm("ABCREALTY")).toEqual({ core: "ABCREALTY", form: null });
  });
  it("folds plurals and INFRASTRUCTURE for review candidates only", () => {
    expect(looseCore("Shree Developers Pvt Ltd")).toBe(looseCore("SHREE DEVELOPER PRIVATE LIMITED"));
    expect(looseCore("ABC Infrastructure Ltd")).toBe(looseCore("ABC INFRA LIMITED"));
    expect(looseCore("Glass Properties LLP")).toBe("GLASSPROPERTY");
  });
});

describe("matchRecord: exact matches (publishable)", () => {
  const idx = buildDevIndex([
    dev(1, "M/s. Lodha Developers Pvt. Ltd."),
    dev(2, "Shapoorji Pallonji Real Estate LLP", { cins: ["AAB-1234"] }),
    dev(3, "Godrej Properties Limited", { cins: ["L74120MH1985PLC035308"] }),
    dev(4, "Lodha Developers Private Limited"), // a spelling variant row of the same legal entity
  ]);

  it("matches the same legal name after normalisation (Pvt. Ltd. = Private Limited; M/s dropped)", () => {
    const m = matchRecord(rec("LODHA DEVELOPERS PRIVATE LIMITED"), idx);
    expect(m.map((x) => [x.developerId, x.kind])).toEqual([[1, "legal_name"], [4, "legal_name"]]);
    expect(m[0].confidence).toBe(0.7);
  });

  it("matches by CIN/LLPIN when we hold it (0.9), even if the printed name differs", () => {
    const m = matchRecord(rec("GODREJ PROPERTIES LTD (FORMERLY GODREJ PROPERTIES & INVESTMENTS)", "L74120MH1985PLC035308"), idx);
    expect(m).toHaveLength(1);
    expect(m[0]).toMatchObject({ developerId: 3, kind: "cin", confidence: 0.9 });
  });

  it("matches an LLP by LLPIN", () => {
    expect(matchRecord(rec("Shapoorji Pallonji Real Estate LLP", "AAB-1234"), idx)[0]).toMatchObject({ developerId: 2, kind: "cin" });
  });
});

describe("matchRecord: similar names must NOT be published", () => {
  const idx = buildDevIndex([
    dev(10, "Sai Developers Private Limited"),
    dev(11, "Sai Developers"), // a firm (no legal form)
    dev(12, "ABC Realty Limited"),
    dev(13, "Kalpataru Properties Private Limited"),
    dev(14, "Raj Infra Projects LLP"),
    dev(15, "Shree Ram Builders Pvt Ltd", { cins: ["U45200MH2010PTC111111"] }),
    dev(16, "Mr. Ramesh Shah", { promoterType: "individual" }),
  ]);

  it("SAM vs SAI: one letter apart is no match at all", () => {
    expect(matchRecord(rec("SAM DEVELOPERS PRIVATE LIMITED"), idx)).toEqual([]);
  });

  it("extra words are no match ('Sai Developers and Builders')", () => {
    expect(matchRecord(rec("SAI DEVELOPERS AND BUILDERS PRIVATE LIMITED"), idx)).toEqual([]);
  });

  it("a company never matches a same-named firm exactly; the firm is not even a review candidate", () => {
    const m = matchRecord(rec("SAI DEVELOPERS PRIVATE LIMITED"), idx);
    expect(m.map((x) => x.developerId)).toEqual([10]);
    expect(m[0].kind).toBe("legal_name");
  });

  it("Limited vs Private Limited goes to review, never exact", () => {
    const m = matchRecord(rec("ABC REALTY PRIVATE LIMITED"), idx);
    expect(m).toHaveLength(1);
    expect(m[0]).toMatchObject({ developerId: 12, kind: "review", confidence: 0.4 });
  });

  it("singular/plural difference goes to review", () => {
    const m = matchRecord(rec("KALPATARU PROPERTY PRIVATE LIMITED"), idx);
    expect(m.map((x) => [x.developerId, x.kind])).toEqual([[13, "review"]]);
  });

  it("LLP vs Private Limited goes to review", () => {
    expect(matchRecord(rec("RAJ INFRA PROJECTS PRIVATE LIMITED"), idx).map((x) => x.kind)).toEqual(["review"]);
  });

  it("a different CIN on the record blocks the exact name match (review)", () => {
    const m = matchRecord(rec("SHREE RAM BUILDERS PRIVATE LIMITED", "U45200MH2015PTC222222"), idx);
    expect(m).toEqual([expect.objectContaining({ developerId: 15, kind: "review" })]);
  });

  it("a person's name is never auto-matched", () => {
    expect(matchRecord(rec("Mr. Ramesh Shah"), idx).every((x) => x.kind === "review")).toBe(true);
  });

  it("a former name equal to ours is a review candidate only", () => {
    const m = matchRecord(rec("NEWCO HOMES PRIVATE LIMITED (formerly known as Kalpataru Properties Private Limited)"), idx);
    expect(m).toEqual([expect.objectContaining({ developerId: 13, kind: "review" })]);
  });

  it("short cores never produce review candidates", () => {
    const i2 = buildDevIndex([dev(20, "AB Limited")]);
    expect(matchRecord(rec("AB PRIVATE LIMITED"), i2)).toEqual([]);
  });
});
