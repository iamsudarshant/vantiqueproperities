import { describe, expect, it } from "vitest";
import { containsContactDetails, validateCharge, validateCorporate, validateDirector, validateMeta } from "./validate";

describe("validateCorporate", () => {
  it("accepts a valid CIN and LLPIN in any case and spacing", () => {
    const a = validateCorporate({ cin_or_llpin: " u70100mh2015ptc123456 " });
    expect(a).toEqual({ ok: true, value: { cin_or_llpin: "U70100MH2015PTC123456" } });
    const b = validateCorporate({ cin_or_llpin: "aab-1234" });
    expect(b.ok && b.value.cin_or_llpin).toBe("AAB-1234");
  });
  it("rejects malformed identifiers", () => {
    for (const v of ["U70100MH2015PTC12345", "X70100MH2015PTC123456", "AAB1234", "AB-1234", "U70100MH15PTC1234567"]) {
      const r = validateCorporate({ cin_or_llpin: v });
      expect(r.ok, v).toBe(false);
    }
  });
  it("clears a field with an empty string", () => {
    expect(validateCorporate({ cin_or_llpin: "", roc: "  " })).toEqual({ ok: true, value: { cin_or_llpin: null, roc: null } });
  });
  it("validates dates, capital and website", () => {
    const r = validateCorporate({ incorporation_date: "2015-02-30", authorised_capital: "1,00,000", paid_up_capital: "2,00,000", website: "example.com" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(Object.keys(r.errors).sort()).toEqual(["incorporation_date", "paid_up_capital", "website"]);
    const ok = validateCorporate({ incorporation_date: "2015-03-12", authorised_capital: "10,00,000", paid_up_capital: "1,00,000", website: "https://sushanku.example" });
    expect(ok).toEqual({ ok: true, value: { incorporation_date: "2015-03-12", authorised_capital: 1000000, paid_up_capital: 100000, website: "https://sushanku.example" } });
    expect(validateCorporate({ incorporation_date: "2999-01-01" }).ok).toBe(false);
  });
  it("refuses contact details in the registered address", () => {
    expect(validateCorporate({ registered_address: "Office 5, SV Road, Mumbai 400062, ph 98200 12345" }).ok).toBe(false);
    expect(validateCorporate({ registered_address: "Office 5, SV Road, Mumbai 400062 info@x.com" }).ok).toBe(false);
    expect(validateCorporate({ registered_address: "Office 5, SV Road, Goregaon West, Mumbai 400062" }).ok).toBe(true);
  });
});

describe("validateDirector", () => {
  it("requires an 8-digit DIN and a plain name", () => {
    expect(validateDirector({ din: "01234567", name: "Ankush Ashok Gupta", designation: "Director", appointedOn: "2015-03-12" })).toEqual({
      ok: true, value: { din: "01234567", name: "Ankush Ashok Gupta", designation: "Director", appointedOn: "2015-03-12", ceasedOn: null },
    });
    expect(validateDirector({ din: "1234567", name: "A B" }).ok).toBe(false);
    expect(validateDirector({ din: "00000000", name: "A B" }).ok).toBe(false);
    expect(validateDirector({ din: "01234567", name: "call 9820012345" }).ok).toBe(false);
    expect(validateDirector({ din: "01234567", name: "x@y.com" }).ok).toBe(false);
    expect(validateDirector({ din: "01234567", name: "A B", appointedOn: "2020-01-01", ceasedOn: "2019-01-01" }).ok).toBe(false);
  });
});

describe("validateCharge", () => {
  it("validates lender, amount and status", () => {
    expect(validateCharge({ lender: "HDFC Bank Limited", amount: "5,00,00,000", createdOn: "2025-10-17", status: "open", chargeId: "100234" })).toEqual({
      ok: true, value: { chargeId: "100234", lender: "HDFC Bank Limited", amount: 50000000, createdOn: "2025-10-17", status: "open" },
    });
    expect(validateCharge({ lender: "", status: "open" }).ok).toBe(false);
    expect(validateCharge({ lender: "Bank", status: "closed" }).ok).toBe(false);
    expect(validateCharge({ lender: "Bank", status: "open", amount: "-5" }).ok).toBe(false);
  });
});

describe("validateMeta", () => {
  it("requires a source note and a 0–1 confidence", () => {
    expect(validateMeta("MCA master data PDF, 2026-11-17", "0.9")).toEqual({ ok: true, value: { sourceNote: "MCA master data PDF, 2026-11-17", confidence: 0.9 } });
    expect(validateMeta("", "0.9").ok).toBe(false);
    expect(validateMeta("MCA master data", "1.5").ok).toBe(false);
    expect(validateMeta("MCA master data", "").ok).toBe(false);
  });
  it("detects contact details", () => {
    expect(containsContactDetails("+91 98200 12345")).toBe(true);
    expect(containsContactDetails("022-26781234")).toBe(true);
    expect(containsContactDetails("Plot 12, Sector 5, Navi Mumbai 400706")).toBe(false);
  });
});
