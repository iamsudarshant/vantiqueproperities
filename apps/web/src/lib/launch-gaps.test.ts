import { describe, expect, it } from "vitest";
import { operationalChecks } from "./launch";
import { leadEmail, leadRetryDelayMinutes, staffDigestEmail } from "./outbox";
import { parseStaffForm } from "./staff";

describe("parseStaffForm (Admin → Users → Add a staff member)", () => {
  const ok = { fullName: "  Priya   Shah ", email: "Priya@Example.com", phone: "", role: "agent", tempMpin: "482913" };
  it("accepts an email-only agent and normalises name and email", () => {
    const r = parseStaffForm(ok);
    expect(r).toEqual({ ok: true, value: { fullName: "Priya Shah", email: "priya@example.com", phone: null, role: "agent", tempMpin: "482913" } });
  });
  it("accepts a phone-only editor (normalised to +91)", () => {
    const r = parseStaffForm({ ...ok, email: "", phone: "98765 43210", role: "editor" });
    expect(r.ok && r.value.phone).toBe("+919876543210");
  });
  it.each([
    [{ email: "", phone: "" }, "email"],
    [{ email: "not-an-email" }, "email"],
    [{ phone: "12345" }, "phone"],
    [{ role: "user" }, "role"],
    [{ fullName: "A" }, "fullName"],
    [{ tempMpin: "12345" }, "tempMpin"],
    [{ tempMpin: "123456" }, "tempMpin"],
    [{ tempMpin: "111111" }, "tempMpin"],
  ])("rejects %j on %s", (patch, field) => {
    const r = parseStaffForm({ ...ok, ...patch });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.field).toBe(field);
  });
});

describe("outbox", () => {
  it("backs off 5, 10, 20 … minutes, capped at 6 hours", () => {
    expect([1, 2, 3, 4].map(leadRetryDelayMinutes)).toEqual([5, 10, 20, 40]);
    expect(leadRetryDelayMinutes(20)).toBe(360);
  });
  const lead = {
    id: 7, name: "Ravi Kumar", phone: "+919876543210", email: null, enquiry_type: "site_visit", subject: null, budget_band: "1-2cr",
    preferred_time: null, message: null, created_at: "2026-12-16 08:00", notify_attempts: 0, project_name: "SKY TOWER", project_slug: "sky-tower", rera: "P5180001",
  };
  it("builds the sales-inbox email, and flags a late delivery", () => {
    const first = leadEmail(lead, "https://x.in");
    expect(first.subject).toContain("Enquiry #7");
    expect(first.text).toContain("https://x.in/admin/leads/7");
    expect(first.text).not.toContain("Delivered late");
    expect(leadEmail({ ...lead, notify_attempts: 2 }, "https://x.in").text).toContain("Delivered late");
  });
  it("staff digest lists each item with its link and no contact data", () => {
    const d = staffDigestEmail([{ title: "Lead #7 was assigned to you", link: "/admin/leads/7" }, { title: "Follow-up due: lead #3 (Asha)", link: null }], "Priya Shah", "https://x.in");
    expect(d.subject).toBe("2 updates: Lead #7 was assigned to you and more");
    expect(d.text).toContain("Hello Priya,");
    expect(d.text).toContain("https://x.in/admin/leads/7");
    expect(d.text).not.toMatch(/\+91|@/);
  });
});

describe("operationalChecks (launch checklist)", () => {
  const base: Facts = {
    production: true, dbUser: "vpapp", trustedProxy: true, smtp: true, staffCount: 2, unsentLeads: 0, stuckLeads: 0,
    outbox: { job: "outbox", last_run_at: "x", last_ok_at: "x", last_error: null, age_min: 3, ok_age_min: 3 },
    backup: { job: "backup", last_run_at: "x", last_ok_at: "x", last_error: null, age_min: 60, ok_age_min: 60 },
    offsiteCopy: true, ffmpeg: true,
  };
  type Facts = Parameters<typeof operationalChecks>[0];
  const open = (f: Partial<Facts>) => operationalChecks({ ...base, ...f }).filter((i) => !i.done).map((i) => i.id);
  it("all done when everything is in place", () => expect(open({})).toEqual([]));
  it("flags missing staff, unsent leads, stale jobs and old backups", () => {
    expect(open({ staffCount: 0 })).toEqual(["staff"]);
    expect(open({ unsentLeads: 1 })).toEqual(["lead_emails"]);
    expect(open({ outbox: null })).toEqual(["jobs"]);
    expect(open({ backup: { ...base.backup!, ok_age_min: 27 * 60 } })).toEqual(["backup"]);
    expect(open({ offsiteCopy: false, smtp: false })).toEqual(["offsite", "smtp_ops"]);
  });
  it("root DB user is required to fix in production only", () => {
    const prod = operationalChecks({ ...base, dbUser: "root" }).find((i) => i.id === "db_user")!;
    const dev = operationalChecks({ ...base, dbUser: "root", production: false }).find((i) => i.id === "db_user")!;
    expect([prod.done, prod.critical, dev.critical]).toEqual([false, true, false]);
  });
});
