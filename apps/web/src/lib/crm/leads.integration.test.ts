/**
 * CRM integration tests against a real test database (runs only with TEST_DATABASE_URL; the database name must end
 * with _test and is DROPPED and recreated, then migrated up to 032_crm.sql):
 *  - a public createEnquiry creates or links a buyer (dedupe by phone) and writes stage history + audit;
 *  - an agent cannot read or move another agent's lead (reported as "not found");
 *  - a move with a stale expectedFrom is rejected, and of two concurrent moves from the same stage only one wins;
 *  - transition rules are enforced on the server (only admins reopen won leads);
 *  - notification dedupe (same dedupe_key → one row; regeneration creates nothing new);
 *  - public enquiries never change or un-archive an existing buyer; concurrent first enquiries for one phone both
 *    succeed with one buyer; an email-only enquiry links to a phone-keyed buyer with that email.
 */
import { resetTestDatabase } from "@/test/pg-test-db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const TEST_URL = process.env.TEST_DATABASE_URL;

vi.mock("../mail", () => ({ sendMail: async () => ({ sent: false, reason: "test" }) }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "user-agent": "vitest" }),
  cookies: async () => ({ get: () => undefined, set: () => {}, delete: () => {} }),
}));

describe.skipIf(!TEST_URL)("CRM leads (integration)", () => {
  let db: typeof import("../db");
  let enq: typeof import("../enquiries");
  let leads: typeof import("./leads");
  let fu: typeof import("./follow-ups");
  let notif: typeof import("./notifications");
  let admin: { id: number; role: "admin" };
  let editor: { id: number; role: "editor" };
  let agentA: { id: number; role: "agent" };
  let agentB: { id: number; role: "agent" };

  beforeAll(async () => {
    await resetTestDatabase(TEST_URL);
    process.env.DATABASE_URL = TEST_URL;
    process.env.AUTH_SECRET ??= "integration-test-secret-0123456789abcdef";
    db = await import("../db");
    enq = await import("../enquiries");
    leads = await import("./leads");
    fu = await import("./follow-ups");
    notif = await import("./notifications");
    const mk = async (email: string, role: string) => Number((await db.execute("INSERT INTO users (email, role) VALUES (?, ?)", [email, role])).insertId);
    admin = { id: await mk("crm-admin@example.test", "admin"), role: "admin" };
    editor = { id: await mk("crm-editor@example.test", "editor"), role: "editor" };
    agentA = { id: await mk("crm-agent-a@example.test", "agent"), role: "agent" };
    agentB = { id: await mk("crm-agent-b@example.test", "agent"), role: "agent" };
  }, 180_000);

  afterAll(async () => {
    await db?.pool().end();
  });

  const publicEnquiry = (name: string, phone: string | undefined, email?: string) =>
    enq.createEnquiry(
      { name, phone, email, enquiryType: "general", consent: true } as Parameters<typeof enq.createEnquiry>[0],
      { ip: "203.0.113.9", userId: null, referrer: null },
    );
  const stageOf = async (id: number) => (await db.query<{ stage: string; status: string }>("SELECT stage, status FROM enquiries WHERE id = ?", [id]))[0];

  it("a public enquiry creates a buyer, links repeat enquiries by phone, and writes stage history + audit", async () => {
    const a = await publicEnquiry("Asha Buyer", "+919820011111");
    const b = await publicEnquiry("Asha B.", "+919820011111", "asha@example.test");
    const c = await publicEnquiry("Email Only", undefined, "only@example.test");
    const rows = await db.query<{ id: number; buyer_id: number; stage: string; lead_source: string }>(
      "SELECT id, buyer_id, stage, lead_source FROM enquiries WHERE id IN (?, ?, ?) ORDER BY id", [a, b, c],
    );
    expect(rows.map((r) => r.stage)).toEqual(["new_lead", "new_lead", "new_lead"]);
    expect(rows[0].lead_source).toBe("website");
    expect(Number(rows[0].buyer_id)).toBe(Number(rows[1].buyer_id));
    expect(Number(rows[2].buyer_id)).not.toBe(Number(rows[0].buyer_id));
    const [buyer] = await db.query<{ full_name: string; email: string | null; n: number }>(
      "SELECT full_name, email, (SELECT COUNT(*) FROM buyers WHERE phone = '+919820011111') n FROM buyers WHERE id = ?", [rows[0].buyer_id],
    );
    expect(Number(buyer.n)).toBe(1);
    expect(buyer.full_name).toBe("Asha Buyer"); // the first name is kept
    // A public (unverified) enquiry never changes an existing buyer: the typed email stays on the enquiry row only.
    expect(buyer.email).toBeNull();
    const hist = await db.query<{ n: number }>("SELECT COUNT(*) n FROM lead_stage_history WHERE enquiry_id IN (?, ?, ?) AND from_stage IS NULL AND to_stage = 'new_lead'", [a, b, c]);
    expect(Number(hist[0].n)).toBe(3);
    const audit = await db.query<{ diff_json: string }>("SELECT diff_json FROM audit_log WHERE action = 'crm.lead.create' AND entity_id = ?", [String(b)]);
    expect(audit).toHaveLength(1);
    expect(audit[0].diff_json).not.toContain("asha@example.test");
  });

  it("an agent cannot read or move another agent's lead", async () => {
    const id = await publicEnquiry("Scoped Lead", "+919820022222");
    await leads.updateLeadMeta(admin, id, { assignedTo: agentA.id });
    expect(await leads.getLead(agentA, id)).not.toBeNull();
    expect(await leads.getLead(agentB, id)).toBeNull();
    const r = await leads.moveLeadStage(agentB, id, "new_lead", "contacted");
    expect(r).toMatchObject({ ok: false, error: "Lead not found." });
    expect((await stageOf(id)).stage).toBe("new_lead");
    await expect(fu.addFollowUp(agentB, id, { dueAt: "2030-01-01 05:00:00", type: "call", notes: null })).rejects.toThrow(/Lead not found/);
    // An agent cannot reassign, even their own lead.
    await leads.updateLeadMeta(agentA, id, { assignedTo: agentB.id });
    expect((await leads.getLead(agentA, id))?.assigned_to).toBe(agentA.id);
    // The owner can move it, and the move is recorded with the actor.
    expect(await leads.moveLeadStage(agentA, id, "new_lead", "contacted")).toEqual({ ok: true, stage: "contacted" });
    expect(await stageOf(id)).toEqual({ stage: "contacted", status: "contacted" });
    const [h] = await db.query<{ from_stage: string; actor_id: number }>("SELECT from_stage, actor_id FROM lead_stage_history WHERE enquiry_id = ? ORDER BY id DESC LIMIT 1", [id]);
    expect(h).toMatchObject({ from_stage: "new_lead" });
    expect(Number(h.actor_id)).toBe(agentA.id);
  });

  it("rejects a stale expectedFrom; of two concurrent moves only one succeeds", async () => {
    const id = await publicEnquiry("Race Lead", "+919820033333");
    const stale = await leads.moveLeadStage(editor, id, "contacted", "follow_up");
    expect(stale.ok).toBe(false);
    expect(stale).toMatchObject({ current: "new_lead" });
    const results = await Promise.all([
      leads.moveLeadStage(editor, id, "new_lead", "contacted"),
      leads.moveLeadStage(admin, id, "new_lead", "site_visit"),
    ]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    const final = (await stageOf(id)).stage;
    expect(["contacted", "site_visit"]).toContain(final);
    const [n] = await db.query<{ n: number }>("SELECT COUNT(*) n FROM lead_stage_history WHERE enquiry_id = ? AND from_stage IS NOT NULL", [id]);
    expect(Number(n.n)).toBe(1);
  });

  it("enforces transition rules on the server (back one stage only; only admins reopen won)", async () => {
    const id = await publicEnquiry("Rules Lead", "+919820044444");
    expect((await leads.moveLeadStage(editor, id, "new_lead", "negotiation")).ok).toBe(true); // forward skip
    expect((await leads.moveLeadStage(editor, id, "negotiation", "contacted")).ok).toBe(false); // back two
    expect((await leads.moveLeadStage(editor, id, "negotiation", "site_visit")).ok).toBe(true); // back one
    expect((await leads.moveLeadStage(editor, id, "site_visit", "won")).ok).toBe(true);
    expect(await stageOf(id)).toEqual({ stage: "won", status: "won" });
    const editorReopen = await leads.moveLeadStage(editor, id, "won", "closing");
    expect(editorReopen.ok).toBe(false);
    expect((await leads.moveLeadStage(admin, id, "won", "closing")).ok).toBe(true);
    expect(await stageOf(id)).toEqual({ stage: "closing", status: "qualified" });
  });

  it("deduplicates notifications", async () => {
    const key = `test:${Date.now()}`;
    expect(await notif.notify(agentA.id, { kind: "test", title: "Hello", dedupeKey: key })).toBe(true);
    expect(await notif.notify(agentA.id, { kind: "test", title: "Hello again", dedupeKey: key })).toBe(false);
    const id = await publicEnquiry("Reminder Lead", "+919820055555");
    await leads.updateLeadMeta(admin, id, { assignedTo: agentA.id });
    await fu.addFollowUp(agentA, id, { dueAt: "2020-01-01 05:00:00", type: "call", notes: "Overdue one" });
    const first = await notif.generateNotifications(agentA, { force: true });
    expect(first).toBeGreaterThanOrEqual(1);
    expect(await notif.generateNotifications(agentA, { force: true })).toBe(0);
    // Throttled without force.
    expect(await notif.generateNotifications(agentA)).toBe(0);
    const rows = await db.query<{ title: string }>("SELECT title FROM notifications WHERE user_id = ? AND kind = 'follow_up.overdue'", [agentA.id]);
    expect(rows).toHaveLength(1);
    expect(rows[0].title).not.toMatch(/\+91/); // no phone numbers in notifications
    // The assignment produced one notification for the agent.
    const [assigned] = await db.query<{ n: number }>("SELECT COUNT(*) n FROM notifications WHERE user_id = ? AND kind = 'lead.assigned' AND entity_id = ?", [agentA.id, String(id)]);
    expect(Number(assigned.n)).toBe(1);
    // Other users' notifications are untouched by markRead.
    await notif.markRead(agentB.id);
    expect(await notif.unreadCount(agentA.id)).toBeGreaterThan(0);
    await notif.markRead(agentA.id);
    expect(await notif.unreadCount(agentA.id)).toBe(0);
  });

  it("every CRM read and write used by the admin pages runs (admin and agent scope)", async () => {
    const buyers = await import("./buyers");
    const visits = await import("./visits");
    const nego = await import("./negotiations");
    const closing = await import("./closing");
    const metrics = await import("./metrics");
    const id = await leads.createLead(editor, {
      buyer: { name: "Walk In", phone: "9820077777", email: null }, projectRef: null, enquiryType: "site_visit", source: "walk_in",
      priority: "high", message: "Wants 2 BHK", budgetBand: null, assignedTo: agentA.id,
    });
    const r1 = await leads.logContact(agentA, id, { contactedAt: "2026-11-20 05:00:00", method: "call", outcome: "reached", notes: "ok" });
    expect(r1.advanced).toBe(true);
    const v = await visits.scheduleVisit(agentA, id, { visitAt: "2030-01-02 06:00:00", projectRef: null, notes: null });
    expect(v.advanced).toBe(true);
    const visitLead = await visits.updateVisit(agentA, v.id, { status: "rescheduled", feedback: null, newVisitAt: "2030-01-03 06:00:00" });
    expect(visitLead).toBe(id);
    const o = await nego.addOffer(editor, id, { offeredPrice: 8_500_000, expectedPrice: 9_000_000, status: "offered", notes: null });
    expect(o.advanced).toBe(true);
    await closing.saveClosing(agentA, id, {
      verificationStatus: "in_progress", bookingStatus: "done", agreementStatus: "in_progress", paymentStatus: "not_started",
      expectedClosingDate: "2030-02-01", actualClosingDate: null, notes: null,
    });
    await expect(closing.setDocumentStatus(agentA, id, "PAN card", "submitted", "ABCDE1234F")).rejects.toThrow(/ID numbers/);
    await closing.setDocumentStatus(agentA, id, "PAN card", "verified", null);
    const fid = await fu.addFollowUp(agentA, id, { dueAt: "2030-01-01 05:00:00", type: "call", notes: null });
    await fu.completeFollowUp(agentA, fid, { status: "done", outcomeNotes: "Spoke" });
    await expect(fu.completeFollowUp(agentA, fid, { status: "done", outcomeNotes: null })).rejects.toThrow(/already closed/);
    const bid = (await leads.getLead(admin, id))!.buyer_id!;
    await buyers.linkBuyerProject(admin, bid, "no-such-project", "preferred").catch((e) => expect(String(e)).toMatch(/No project/));
    for (const actor of [admin, agentA, agentB]) {
      const empty = { sql: "1=1", params: [] as unknown[] };
      await leads.listLeads(actor, { segment: "active", where: empty, sort: "next_follow_up", dir: "asc", limit: 10, offset: 0 });
      await leads.leadSegmentCounts(actor);
      const board = await leads.boardLeads(actor, empty);
      if (actor === agentB) expect(Object.values(board.counts).reduce((a, b) => a + b, 0)).toBe(0);
      await buyers.listBuyers(actor, { where: empty, sort: "last_contact", dir: "desc", limit: 10, offset: 0 });
      await fu.listFollowUps(actor, "overdue", { limit: 10, offset: 0, assignee: agentA.id });
      await visits.listVisits(actor, "upcoming", { limit: 10, offset: 0 });
      await nego.listNegotiations(actor, { limit: 10, offset: 0 });
      await closing.listClosings(actor, "open", { limit: 10, offset: 0 });
      await metrics.crmMetrics(actor);
      await metrics.agentWorklist(actor);
      expect(await buyers.getBuyer(actor, bid) == null).toBe(actor === agentB);
    }
    const lead = await leads.getLead(agentA, id);
    expect(lead).toMatchObject({ stage: "negotiation", priority: "high", lead_source: "walk_in" });
    expect((await leads.leadTimeline(id)).length).toBeGreaterThan(5);
    expect(await leads.leadStageHistory(id)).toHaveLength(4); // created, contacted, site_visit, negotiation
    expect((await closing.leadClosing(id))?.documents.find((d) => d.doc_type === "PAN card")?.status).toBe("verified");
    expect(await visits.leadVisits(id)).toHaveLength(2);
    const rep = await metrics.crmReports(admin, 90);
    expect(rep.byStage.length).toBeGreaterThan(0);
    expect((await metrics.agentWorkload(admin)).some((a) => a.id === agentA.id)).toBe(true);
    await expect(metrics.crmReports(agentA, 90)).rejects.toThrow();
    // Archive: admin only; archived leads disappear from every scope.
    await expect(leads.archiveLead(editor, id, null)).rejects.toThrow(/administrator/);
    await leads.archiveLead(admin, id, "test");
    expect(await leads.getLead(admin, id)).toBeNull();
  });

  it("public enquiries never change or un-archive an existing buyer; staff leads restore with an audit row", async () => {
    const buyers = await import("./buyers");
    const first = await publicEnquiry("Archived Buyer", "+919820066666");
    const [{ buyer_id: buyerId }] = await db.query<{ buyer_id: number }>("SELECT buyer_id FROM enquiries WHERE id = ?", [first]);
    await buyers.archiveBuyer(admin, Number(buyerId));
    const again = await publicEnquiry("Someone Else", "+919820066666", "attacker@example.test");
    const [link] = await db.query<{ buyer_id: number }>("SELECT buyer_id FROM enquiries WHERE id = ?", [again]);
    expect(Number(link.buyer_id)).toBe(Number(buyerId));
    const [b] = await db.query<{ email: string | null; deleted_at: string | null }>("SELECT email, deleted_at FROM buyers WHERE id = ?", [buyerId]);
    expect(b.email).toBeNull();
    expect(b.deleted_at).not.toBeNull();
    const [ev] = await db.query<{ payload_json: string }>("SELECT payload_json FROM enquiry_events WHERE enquiry_id = ? AND kind = 'created'", [again]);
    expect(ev.payload_json).toContain("buyerArchived");
    // A staff-created lead for the same phone restores the buyer, audited.
    await leads.createLead(editor, {
      buyer: { name: "Archived Buyer", phone: "+919820066666", email: null }, projectRef: null, enquiryType: "general", source: "walk_in",
      priority: "normal", budgetBand: null, message: null, assignedTo: null,
    });
    const [restored] = await db.query<{ deleted_at: string | null }>("SELECT deleted_at FROM buyers WHERE id = ?", [buyerId]);
    expect(restored.deleted_at).toBeNull();
    const audit = await db.query<{ n: number }>("SELECT COUNT(*) n FROM audit_log WHERE action = 'crm.buyer.restore' AND entity_id = ?", [String(buyerId)]);
    expect(Number(audit[0].n)).toBe(1);
  });

  it("concurrent first enquiries for one new phone both succeed and share one buyer", async () => {
    const ids = await Promise.all([1, 2, 3, 4].map((i) => publicEnquiry(`Racer ${i}`, "+919820088888")));
    const rows = await db.query<{ buyer_id: number }>("SELECT buyer_id FROM enquiries WHERE id IN (?, ?, ?, ?)", ids);
    expect(rows).toHaveLength(4);
    expect(new Set(rows.map((r) => Number(r.buyer_id))).size).toBe(1);
    const [n] = await db.query<{ n: number }>("SELECT COUNT(*) n FROM buyers WHERE phone = '+919820088888'");
    expect(Number(n.n)).toBe(1);
  });

  it("an email-only enquiry links to a phone-keyed buyer with that email", async () => {
    const staffLead = await leads.createLead(editor, {
      buyer: { name: "Phone Keyed", phone: "+919820099999", email: "keyed@example.test" }, projectRef: null, enquiryType: "general", source: "walk_in",
      priority: "normal", budgetBand: null, message: null, assignedTo: null,
    });
    const id = await publicEnquiry("Phone Keyed", undefined, "keyed@example.test");
    const rows = await db.query<{ buyer_id: number }>("SELECT buyer_id FROM enquiries WHERE id IN (?, ?) ORDER BY id", [staffLead, id]);
    expect(Number(rows[1].buyer_id)).toBe(Number(rows[0].buyer_id));
  });

  it("markSpam moves a lead to Lost through the transition rules", async () => {
    const id = await publicEnquiry("Spam Lead", "+919820055555");
    await leads.markSpam(editor, id);
    expect(await stageOf(id)).toEqual({ stage: "lost", status: "spam" });
    expect((await leads.moveLeadStage(editor, id, "lost", "contacted")).ok).toBe(false); // only admins reopen
  });
});
