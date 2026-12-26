import { describe, expect, it } from "vitest";
import { parseContact } from "./contact-schema";

const good = { name: "Asha Rao", email: "Asha@Example.test", subject: "Report a data correction", message: "The completion date for P51800000001 looks wrong.", consent: true };

describe("contact form schema", () => {
  it("accepts a valid message, lower-cases email, phone optional", () => {
    const r = parseContact(good);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.data).toMatchObject({ email: "asha@example.test", subject: "Report a data correction" });
      expect(r.data.phone).toBeUndefined();
    }
  });
  it("normalises an Indian mobile number", () => {
    const r = parseContact({ ...good, phone: "098200 12345" });
    expect(r.ok && r.data.phone).toBe("+919820012345");
  });
  it("reports field errors", () => {
    const r = parseContact({ name: "A", email: "x", phone: "12", subject: "Hack", message: "short", consent: false });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(Object.keys(r.fieldErrors).sort()).toEqual(["consent", "email", "message", "name", "phone", "subject"]);
      expect(r.spam).toBe(false);
    }
  });
  it("requires consent and an email", () => {
    expect(parseContact({ ...good, consent: false }).ok).toBe(false);
    expect(parseContact({ ...good, email: "" }).ok).toBe(false);
  });
  it("flags honeypot submissions as spam", () => {
    const r = parseContact({ ...good, website: "http://spam.example" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.spam).toBe(true);
  });
  it("caps message length", () => {
    expect(parseContact({ ...good, message: "x".repeat(2001) }).ok).toBe(false);
  });
});
