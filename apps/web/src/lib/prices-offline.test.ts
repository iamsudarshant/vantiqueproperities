import { describe, expect, it } from "vitest";
import { parseConsultation, consultationMessage } from "./content/consultation-schema";
import { checkPrices, formatRupees, parseRupees } from "./field/money";
import { parseDay } from "./field/possession";
import { configFromOp, isRetryable, OpError, structureFromOp } from "./offline/ops";

describe("parseRupees (builder asking / sellable price)", () => {
  it.each([
    ["1,10,00,000", 11_000_000], ["11000000", 11_000_000], ["₹ 1.1 Cr", 11_000_000], ["1.10cr", 11_000_000],
    ["110 L", 11_000_000], ["95 lakhs", 9_500_000], ["Rs. 1,72,00,000", 17_200_000], ["850k", 850_000],
  ])("%s → %d", (raw, want) => expect(parseRupees(raw)).toBe(want));
  it("returns null for blank", () => { expect(parseRupees("")).toBeNull(); expect(parseRupees(null)).toBeNull(); });
  it.each(["abc", "1.5", "1,1,0x", "-5", "1 cr 2"])("rejects %s", (raw) => expect(parseRupees(raw)).toBeNaN());
  it("formats in Indian grouping", () => { expect(formatRupees(11_000_000)).toBe("1,10,00,000"); expect(formatRupees(null)).toBe(""); });
});

describe("checkPrices", () => {
  it("accepts asking only, and asking + sellable", () => {
    expect(checkPrices(11_000_000, null)).toBeNull();
    expect(checkPrices(11_000_000, 10_100_000)).toBeNull();
    expect(checkPrices(null, null)).toBeNull();
  });
  it("requires asking before sellable", () => expect(checkPrices(null, 10_100_000)).toMatch(/asking price before/));
  it("rejects NaN, zero and absurd values", () => {
    expect(checkPrices(NaN, null)).toMatch(/whole rupees/);
    expect(checkPrices(0, null)).toMatch(/whole rupees/);
    expect(checkPrices(1e12, null)).toMatch(/whole rupees/);
    expect(checkPrices(11_000_000, 1.5)).toMatch(/Sellable/);
  });
});

describe("parseConsultation (buyer request, no login)", () => {
  const ok = { name: "Ravi Kumar", phone: "98765 43210", email: "", lookingFor: ["2 BHK"], callTime: "Any time", consent: true };
  it("accepts name + phone with optional email blank", () => {
    const r = parseConsultation(ok);
    expect(r.ok).toBe(true);
    if (r.ok) { expect(r.data.phone).toBe("+919876543210"); expect(r.data.email).toBeUndefined(); }
  });
  it("lowercases a given email", () => {
    const r = parseConsultation({ ...ok, email: "Ravi@Example.COM" });
    expect(r.ok && r.data.email).toBe("ravi@example.com");
  });
  it("requires a valid phone and consent", () => {
    const r = parseConsultation({ ...ok, phone: "123", consent: false });
    expect(r.ok).toBe(false);
    if (!r.ok) { expect(r.fieldErrors.phone).toBeTruthy(); expect(r.fieldErrors.consent).toBeTruthy(); expect(r.spam).toBe(false); }
  });
  it("flags the honeypot as spam", () => {
    const r = parseConsultation({ ...ok, website: "http://x" });
    expect(!r.ok && r.spam).toBe(true);
  });
  it("builds the staff-facing message", () => {
    expect(consultationMessage({ lookingFor: ["1 BHK", "2 BHK"], area: "Thane", message: "Ready by 2027" }))
      .toBe("Looking for: 1 BHK, 2 BHK\nPreferred area: Thane\nReady by 2027");
  });
});

describe("parseDay (possession dates)", () => {
  it("passes ISO dates and blanks", () => { expect(parseDay("2027-06-30", "Possession")).toBe("2027-06-30"); expect(parseDay("", "x")).toBeNull(); });
  it.each(["2027-02-30", "30/06/2027", "1999-01-01", "2027-13-01"])("rejects %s", (raw) => expect(() => parseDay(raw, "Possession")).toThrow(/Possession/));
});

describe("offline ops", () => {
  const user = { name: "Asha" };
  it("maps a config.add op to whole-rupee asking/sellable prices", () => {
    const c = configFromOp({ unitType: "2BHK", askingPrice: 18_000_000, sellablePrice: "17200000", carpetMin: 650 }, user, "2026-12-16T10:00:00Z");
    expect(c).toMatchObject({ askingPrice: 18_000_000, sellablePrice: 17_200_000, carpetMin: 650, confidence: "indicative", sourceRef: "Offline app: Asha, 2026-12-16" });
    expect(c.structure?.unitType).toBe("2BHK");
  });
  it("rejects fractional rupees and unknown types as final errors", () => {
    expect(() => configFromOp({ askingPrice: 1.5 }, user, undefined)).toThrow(OpError);
    expect(() => structureFromOp({ configType: "weird" })).toThrow(OpError);
  });
  it("uses a custom label only for CUSTOM / empty unit type", () => {
    expect(structureFromOp({ unitType: "CUSTOM", customLabel: "Penthouse" })).toMatchObject({ unitType: null, customLabel: "Penthouse" });
    expect(structureFromOp({ unitType: "3BHK", customLabel: "ignored" }).customLabel).toBeNull();
  });
  it("retries only infrastructure errors", () => {
    expect(isRetryable(Object.assign(new Error("x"), { code: "ECONNREFUSED" }))).toBe(true);
    expect(isRetryable(new OpError("bad"))).toBe(false);
    expect(isRetryable(Object.assign(new Error("x"), { code: "ER_DUP_ENTRY" }))).toBe(false);
  });
});

describe("buyerFromOp (offline walk-in lead)", () => {
  it("normalises phone and email", async () => {
    const { buyerFromOp } = await import("./offline/ops");
    expect(buyerFromOp({ name: " Ravi  Kumar ", phone: "98765 43210", email: "R@X.COM" })).toEqual({ name: "Ravi Kumar", phone: "+919876543210", email: "r@x.com" });
    expect(buyerFromOp({ name: "Ravi", email: "r@x.com" }).phone).toBeNull();
  });
  it("needs a name and one valid way to reach the buyer", async () => {
    const { buyerFromOp } = await import("./offline/ops");
    expect(() => buyerFromOp({ name: "R", phone: "9876543210" })).toThrow(/name/);
    expect(() => buyerFromOp({ name: "Ravi" })).toThrow(/mobile number or email/);
    expect(() => buyerFromOp({ name: "Ravi", phone: "123" })).toThrow(/valid mobile/);
    expect(() => buyerFromOp({ name: "Ravi", email: "nope" })).toThrow(/valid email/);
  });
});

describe("checkNote (staff project notes)", async () => {
  const { checkNote, NOTE_MAX } = await import("./field/notes");
  it("trims and keeps line breaks", () => expect(checkNote("  Sample flat ready \r\n Tower B  ")).toEqual({ ok: true, body: "Sample flat ready\n Tower B" }));
  it("rejects empty and too-long notes", () => {
    expect(checkNote("   ").ok).toBe(false);
    expect(checkNote("x".repeat(NOTE_MAX + 1)).ok).toBe(false);
  });
});
