import { describe, expect, it } from "vitest";
import { goLiveChecklist, SETTING_DEFS, validateSetting, validateSettings } from "./settings-schema";

describe("site settings validation", () => {
  it("blank clears a value; whitespace and control characters are cleaned", () => {
    expect(validateSetting("company_legal_name", "   ")).toEqual({ ok: true, value: "" });
    expect(validateSetting("company_legal_name", "  Acme \u0007 Realty\tLLP ")).toEqual({ ok: true, value: "Acme Realty LLP" });
    expect(validateSetting("registered_address", " Line 1 \r\n\r\n  Line 2 ")).toEqual({ ok: true, value: "Line 1\nLine 2" });
  });
  it("rejects unknown keys, non-strings and angle brackets", () => {
    expect(validateSetting("nope", "x").ok).toBe(false);
    expect(validateSetting("company_legal_name", 5).ok).toBe(false);
    expect(validateSetting("company_legal_name", "<script>").ok).toBe(false);
  });
  it("emails are validated and lower-cased", () => {
    expect(validateSetting("contact_email", "Team@Example.TEST")).toEqual({ ok: true, value: "team@example.test" });
    expect(validateSetting("grievance_officer_email", "not-an-email").ok).toBe(false);
  });
  it("phones need 8 to 15 digits", () => {
    expect(validateSetting("contact_phone", "+91 98200 12345").ok).toBe(true);
    expect(validateSetting("contact_phone", "12345").ok).toBe(false);
    expect(validateSetting("contact_phone", "call me").ok).toBe(false);
  });
  it("social links must be https on the right host", () => {
    expect(validateSetting("social_linkedin", "https://www.linkedin.com/company/x").ok).toBe(true);
    expect(validateSetting("social_linkedin", "http://www.linkedin.com/company/x").ok).toBe(false);
    expect(validateSetting("social_linkedin", "https://evil.example/linkedin.com").ok).toBe(false);
    expect(validateSetting("social_x", "https://twitter.com/x").ok).toBe(true);
    expect(validateSetting("social_instagram", "javascript:alert(1)").ok).toBe(false);
  });
  it("dates must be real calendar dates; months 1-120", () => {
    expect(validateSetting("privacy_effective_date", "2026-11-18")).toEqual({ ok: true, value: "2026-11-18" });
    expect(validateSetting("privacy_effective_date", "2026-02-30").ok).toBe(false);
    expect(validateSetting("privacy_effective_date", "18/11/2026").ok).toBe(false);
    expect(validateSetting("enquiry_retention_months", "024")).toEqual({ ok: true, value: "24" });
    expect(validateSetting("enquiry_retention_months", "0").ok).toBe(false);
    expect(validateSetting("enquiry_retention_months", "2.5").ok).toBe(false);
  });
  it("GSTIN format and registration numbers upper-cased", () => {
    expect(validateSetting("company_gstin", "27abcde1234f1z5")).toEqual({ ok: true, value: "27ABCDE1234F1Z5" });
    expect(validateSetting("company_gstin", "ABC").ok).toBe(false);
    expect(validateSetting("maharera_agent_reg_no", "a51800012345")).toEqual({ ok: true, value: "A51800012345" });
  });
  it("validateSettings reports every field error", () => {
    const r = validateSettings({ contact_email: "bad", contact_phone: "1" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(Object.keys(r.errors).sort()).toEqual(["contact_email", "contact_phone"]);
    const ok = validateSettings({ contact_email: "a@b.test" });
    expect(ok.ok && ok.values.contact_email).toBe("a@b.test");
  });
});

describe("go-live checklist", () => {
  it("flags every required setting, the lawyer review and env checks until done", () => {
    const empty = goLiveChecklist({}, { smtpConfigured: false, siteUrlIsPublic: false });
    const required = SETTING_DEFS.filter((d) => d.required && d.key !== "legal_reviewed_on").map((d) => d.key);
    for (const k of required) expect(empty.find((c) => c.id === k)?.done).toBe(false);
    expect(empty.find((c) => c.id === "legal_review")).toMatchObject({ done: false });
    expect(empty.find((c) => c.id === "legal_review")?.detail).toMatch(/lawyer/);
    expect(empty.find((c) => c.id === "smtp")?.done).toBe(false);

    const full = Object.fromEntries(SETTING_DEFS.filter((d) => d.required).map((d) => [d.key, "x"]));
    const done = goLiveChecklist(full, { smtpConfigured: true, siteUrlIsPublic: true });
    expect(done.every((c) => c.done)).toBe(true);
  });
});
