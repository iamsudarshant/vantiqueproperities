import { describe, expect, it } from "vitest";
import { enquirySchema, normalizePhone } from "./enquiry-schema";

describe("normalizePhone", () => {
  it("normalises Indian mobiles", () => {
    expect(normalizePhone("98200 12345")).toBe("+919820012345");
    expect(normalizePhone("+91-98200-12345")).toBe("+919820012345");
    expect(normalizePhone("098200 12345")).toBe("+919820012345");
    expect(normalizePhone("12345")).toBeNull();
    expect(normalizePhone("5820012345")).toBeNull(); // Indian mobiles start 6–9
  });
});

describe("enquirySchema", () => {
  const base = { name: "Asha", phone: "9820012345", consent: true as const };
  it("accepts a minimal valid enquiry", () => {
    const r = enquirySchema.safeParse(base);
    expect(r.success).toBe(true);
    if (r.success) expect(r.data.phone).toBe("+919820012345");
  });
  it("requires consent", () => {
    expect(enquirySchema.safeParse({ ...base, consent: false }).success).toBe(false);
  });
  it("requires a phone or email", () => {
    expect(enquirySchema.safeParse({ name: "Asha", consent: true }).success).toBe(false);
    expect(enquirySchema.safeParse({ name: "Asha", email: "a@b.in", consent: true }).success).toBe(true);
  });
  it("rejects bots filling the honeypot and bad slugs", () => {
    expect(enquirySchema.safeParse({ ...base, website: "http://spam" }).success).toBe(false);
    expect(enquirySchema.safeParse({ ...base, projectSlug: "../etc" }).success).toBe(false);
  });
});
