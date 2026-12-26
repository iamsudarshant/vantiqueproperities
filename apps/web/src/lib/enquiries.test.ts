import { describe, expect, it } from "vitest";
import { ENQUIRY_STATUSES, parseAssignee } from "./enquiries";

describe("parseAssignee (regression: assignee id was accepted unchecked)", () => {
  it("maps empty to unassigned and digits to an id", () => {
    expect(parseAssignee("")).toBeNull();
    expect(parseAssignee(null)).toBeNull();
    expect(parseAssignee(" 12 ")).toBe(12);
  });
  it.each(["abc", "-1", "0", "1.5", "1e3", "12;DROP", "9".repeat(20)])("rejects %j", (v) => {
    expect(() => parseAssignee(v)).toThrow(/Invalid assignee/);
  });
});

describe("leadSourceFor (CRM lead source of a public enquiry)", () => {
  it("uses a valid ctx.leadSource, else contact_form for Contact-us messages, else website", async () => {
    const { leadSourceFor } = await import("./enquiries");
    expect(leadSourceFor({}, null)).toBe("website");
    expect(leadSourceFor({ subject: "Hello" })).toBe("contact_form");
    expect(leadSourceFor({ subject: "Hello" }, "campaign")).toBe("campaign");
    expect(leadSourceFor({}, "not-a-source")).toBe("website");
  });
});

describe("ENQUIRY_STATUSES (kept for the legacy workflow)", () => {
  it("is unchanged", () => {
    expect(ENQUIRY_STATUSES).toEqual(["new", "contacted", "qualified", "visit", "won", "lost", "spam"]);
  });
});
