import { describe, expect, it } from "vitest";
import {
  identifierKind, inferPromoterType, isFullPan, isValidDin, normaliseAddress, normalisePromoterName, registryApplicable,
} from "./normalise";

const n = (s: string) => normalisePromoterName(s).name;
const k = (s: string) => normalisePromoterName(s).key;

describe("normalisePromoterName", () => {
  it("canonicalises private-limited spellings", () => {
    const want = "XYZ PRIVATE LIMITED";
    for (const s of ["XYZ PVT LTD", "XYZ Pvt. Ltd.", "XYZ P LTD", "XYZ P. Ltd.", "XYZ (P) Ltd", "xyz private ltd", "XYZ PRIVATE LIMITED", "XYZ Pvt.Ltd", "XYZ Private Limtied", "XYZ PVT LTS"]) {
      expect(n(s), s).toBe(want);
    }
    expect(n("GundechaConstructionPvtLtd")).toBe("GUNDECHACONSTRUCTION PRIVATE LIMITED");
  });

  it("canonicalises LTD and LLP variants", () => {
    expect(n("Skyline Millars Ltd")).toBe("SKYLINE MILLARS LIMITED");
    expect(n("ABC L.L.P.")).toBe("ABC LLP");
    expect(n("ABC Limited Liability Partnership")).toBe("ABC LLP");
    expect(n("SMB PropertiesLLP")).toBe("SMB PROPERTIES LLP");
  });

  it("strips M/S and MESSRS prefixes", () => {
    for (const s of ["M/s Tirupati Developers", "M/S. TIRUPATI DEVELOPERS", "M/S.TIRUPATI DEVELOPERS", "Messrs Tirupati Developers", "MESSRS. Tirupati Developers"]) {
      expect(n(s), s).toBe("TIRUPATI DEVELOPERS");
    }
    // "M/SAI" is not a prefix.
    expect(n("M/SAI HOMES")).toBe("M SAI HOMES");
  });

  it("treats & and AND alike, and collapses initials and spacing", () => {
    expect(k("OM SAI BUILDERS & DEVELOPERS")).toBe(k("Om Sai Builders and Developers"));
    expect(n("K.S. Builders and Developers")).toBe("KS BUILDERS AND DEVELOPERS");
    expect(k("D P HOMES")).toBe(k("D.P. Homes"));
    expect(k("VaibhavLaxmi Builders")).toBe(k("Vaibhav Laxmi Builders"));
    expect(n("CRYSTAL CONSTRUCTION CO.")).toBe("CRYSTAL CONSTRUCTION COMPANY");
    expect(n("The Impressions")).toBe("IMPRESSIONS");
    expect(n("NEWA TECHNOCITY (I) PRIVATE LIMITED")).toBe("NEWA TECHNOCITY INDIA PRIVATE LIMITED");
  });

  it("extracts former names", () => {
    const r = normalisePromoterName("MAHINDRA HAPPINEST DEVELOPERS LIMITED(Formerly known as Mahindra Happinest Developers Pvt. LTD)");
    expect(r.name).toBe("MAHINDRA HAPPINEST DEVELOPERS LIMITED");
    expect(r.formerNames.map((f) => f.name)).toEqual(["MAHINDRA HAPPINEST DEVELOPERS PRIVATE LIMITED"]);
  });

  it("returns an empty key for punctuation-only input", () => {
    expect(k(" -- ")).toBe("");
  });
});

describe("inferPromoterType", () => {
  const t = (s: string) => inferPromoterType(n(s));
  it("company / llp from suffix", () => {
    expect(t("Sushanku Realty Pvt Ltd")).toBe("company");
    expect(t("Sushanku Builders Ltd")).toBe("company");
    expect(t("Arvian Realty LLP")).toBe("llp");
  });
  it("societies, trusts and authorities", () => {
    expect(t("Indu Smruti CHS Ltd")).toBe("society");
    expect(t("SHREE PRABHUCHARAN CO-OP HOUSING SOCIETY")).toBe("society");
    expect(t("DR. NARANJI MONJI VORA CHARITABLE TRUST")).toBe("trust");
    expect(t("MAHARASHTRA HOUSING AND AREA DEVELOPMENT AUTHORITY")).toBe("government");
  });
  it("leaves firms and unclear names unknown", () => {
    expect(t("savera construction co")).toBeNull();
    expect(t("L.K.ASSOCIATES")).toBeNull();
    expect(t("RITU DEVELOPERS")).toBeNull();
    expect(t("SUSHMA VIVEK SINGH")).toBeNull();
    expect(t("SHRI KRISHNA VASTU")).toBeNull();
  });
  it("individual only with an honorific and no business word", () => {
    expect(t("Mr. Ravi Yallappa Vhatkar")).toBe("individual");
    expect(t("Dr Chandrashekhar Raghunath Dound")).toBe("individual");
    expect(t("Mr. Ravi Developers")).toBeNull();
  });
  it("registry applicability", () => {
    expect(registryApplicable("company")).toBe(true);
    expect(registryApplicable("society")).toBe(false);
    expect(registryApplicable(null)).toBeNull();
  });
});

describe("normaliseAddress", () => {
  it("normalises abbreviations and requires a pincode", () => {
    const a = normaliseAddress("Office No. 5, Sushanku Bldg, S.V. Rd, Goregaon (W), Mumbai - 400062");
    const b = normaliseAddress("OFFICE 5 SUSHANKU BUILDING S V ROAD GOREGAON WEST MUMBAI 400062, Maharashtra, India");
    expect(a).not.toBeNull();
    expect(a).toBe(b);
    expect(normaliseAddress("Mumbai 400062")).toBeNull();
    expect(normaliseAddress("Some long address without pin code here")).toBeNull();
    expect(normaliseAddress(null)).toBeNull();
  });
});

describe("identifiers", () => {
  it("validates CIN, LLPIN, DIN, PAN", () => {
    expect(identifierKind("U70100MH2015PTC123456")).toBe("cin");
    expect(identifierKind("u70100mh2015ptc123456")).toBe("cin");
    expect(identifierKind("L70100MH2015PLC123456")).toBe("cin");
    expect(identifierKind("X70100MH2015PTC123456")).toBeNull();
    expect(identifierKind("U70100MH2015PTC12345")).toBeNull();
    expect(identifierKind("AAB-1234")).toBe("llpin");
    expect(identifierKind("AAB1234")).toBeNull();
    expect(isValidDin("01234567")).toBe(true);
    expect(isValidDin("1234567")).toBe(false);
    expect(isFullPan("AAACX1234K")).toBe(true);
    expect(isFullPan("AAACX****K")).toBe(false);
  });
});
