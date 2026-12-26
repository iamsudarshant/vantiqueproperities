import { beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => [] as { sql: string; params: unknown[] }[]);
vi.mock("./db", () => ({
  execute: async (sql: string, params: unknown[]) => {
    calls.push({ sql, params });
    return { insertId: 1, affectedRows: 1 };
  },
}));

import { REDACTED, redactDiff, writeAudit } from "./audit";

describe("redactDiff", () => {
  it("redacts phone/email/whatsapp keys at any depth and keeps everything else", () => {
    const out = redactDiff({
      before: { stage: "new_lead", phone: "+919820012345", buyer: { email: "a@b.c", whatsappNumber: "+911234567890", name: "A" } },
      after: { stage: "contacted", contacts: [{ mobile: "98200", note: "ok" }], primaryEmail: "x@y.z" },
    });
    expect(out).toEqual({
      before: { stage: "new_lead", phone: REDACTED, buyer: { email: REDACTED, whatsappNumber: REDACTED, name: "A" } },
      after: { stage: "contacted", contacts: [{ mobile: REDACTED, note: "ok" }], primaryEmail: REDACTED },
    });
  });

  it("keeps empty contact values as they are (records that a value was cleared)", () => {
    expect(redactDiff({ before: { phone: "+91" }, after: { phone: null, email: "" } })).toEqual({
      before: { phone: REDACTED }, after: { phone: null, email: "" },
    });
  });

  it("does not mutate the input and handles primitives", () => {
    const input = { after: { phone: "1" } };
    redactDiff(input);
    expect(input.after.phone).toBe("1");
    expect(redactDiff(5)).toBe(5);
    expect(redactDiff(null)).toBeNull();
  });
});

describe("writeAudit", () => {
  beforeEach(() => void (calls.length = 0));

  it("writes one audit_log row with a redacted JSON diff", async () => {
    await writeAudit(null, 7, "crm.lead.stage", "enquiry", 42, { before: { stage: "new_lead" }, after: { stage: "won", email: "a@b.c" } });
    expect(calls).toHaveLength(1);
    expect(calls[0].sql).toMatch(/INSERT INTO audit_log \(actor_id, action, entity_type, entity_id, diff_json\)/);
    const [actor, action, type, id, diff] = calls[0].params;
    expect([actor, action, type, id]).toEqual([7, "crm.lead.stage", "enquiry", "42"]);
    expect(JSON.parse(diff as string)).toEqual({ before: { stage: "new_lead" }, after: { stage: "won", email: REDACTED } });
  });

  it("stores NULL diff when none is given and uses the caller's connection when passed", async () => {
    const q = vi.fn(async () => [{}]);
    await writeAudit({ query: q } as never, null, "crm.buyer.create", "buyer", "9");
    expect(calls).toHaveLength(0);
    expect(q).toHaveBeenCalledWith(expect.stringContaining("INSERT INTO audit_log"), [null, "crm.buyer.create", "buyer", "9", null]);
  });
});
