/**
 * Visitors & leads integration tests against a real scratch database (runs only with TEST_DATABASE_URL; the database
 * name must end with _test and is DROPPED and recreated, then migrated to the latest migration, including 038):
 *  - the beacon route counts an anonymous visitor once per day as unique (cookie), every load as a view, a signed-in
 *    customer as signed-in, and never counts crawlers, cross-site requests, staff or unpublished projects;
 *  - one browser counts once a day even when the visitor signs in mid-visit (signed_in_visitors <= unique_visitors),
 *    and Do Not Track / Global Privacy Control visits add to views only (no cookie, no seen-set row);
 *  - the seen-set of earlier days is pruned while the daily aggregate is kept;
 *  - "Add lead" on the project page creates a lead for THIS project through the CRM (buyer dedupe by phone, stage
 *    history, timeline, audit) and applies the starting stage under the transition rules; editors only;
 *  - projectAudience counts follow CRM scoping (an agent sees only their own leads; shortlists are project-wide).
 */
import { resetTestDatabase } from "@/test/pg-test-db";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const TEST_URL = process.env.TEST_DATABASE_URL;

type U = { id: number; role: "user" | "agent" | "editor" | "admin" } | null;
const state: { headers: Record<string, string>; cookies: Map<string, string>; user: U } = { headers: {}, cookies: new Map(), user: null };

vi.mock("../mail", () => ({ sendMail: async () => ({ sent: false, reason: "test" }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers(state.headers),
  cookies: async () => ({
    get: (k: string) => (state.cookies.has(k) ? { name: k, value: state.cookies.get(k)! } : undefined),
    set: (k: string, v: string) => void state.cookies.set(k, v),
    delete: (k: string) => void state.cookies.delete(k),
  }),
}));
vi.mock("../auth", async (orig) => {
  const real = await orig<typeof import("../auth")>();
  const user = async () => (state.user ? { ...state.user, email: null, phone: null, label: `u${state.user.id}`, fullName: null, mustChangeMpin: false } : null);
  return { ...real, getCurrentUser: user };
});
vi.mock("../authz", async () => {
  const { hasRole } = await vi.importActual<typeof import("../auth")>("../auth");
  const u = () => (state.user ? { ...state.user, email: null, phone: null, label: `u${state.user.id}`, fullName: null, mustChangeMpin: false } : null);
  return {
    requireRole: async () => u(),
    assertRole: async (min: "agent" | "editor" | "admin") => {
      const x = u();
      if (!x || !hasRole(x, min)) throw new Error("Not authorised");
      return x;
    },
  };
});

const CHROME = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const HOST = "localhost:3000";

describe.skipIf(!TEST_URL)("Visitors & leads (integration)", () => {
  let db: typeof import("../db");
  let route: typeof import("../../app/api/track/project-view/route");
  let views: typeof import("./project-views");
  let audience: typeof import("../crm/project-audience");
  let actions: typeof import("../../app/admin/projects/audience-actions");
  let projectId: number;
  let draftId: number;
  let admin: { id: number; role: "admin" };
  let editor: { id: number; role: "editor" };
  let agentA: { id: number; role: "agent" };
  let agentB: { id: number; role: "agent" };
  let customer: { id: number; role: "user" };

  beforeAll(async () => {
    await resetTestDatabase(TEST_URL);
    process.env.DATABASE_URL = TEST_URL;
    process.env.AUTH_SECRET ??= "integration-test-secret-0123456789abcdef";
    process.env.NEXT_PUBLIC_SITE_URL = `http://${HOST}`;
    db = await import("../db");
    route = await import("../../app/api/track/project-view/route");
    views = await import("./project-views");
    audience = await import("../crm/project-audience");
    actions = await import("../../app/admin/projects/audience-actions");
    const mk = async (email: string, role: string) => Number((await db.execute("INSERT INTO users (email, role) VALUES (?, ?)", [email, role])).insertId);
    admin = { id: await mk("pa-admin@example.test", "admin"), role: "admin" };
    editor = { id: await mk("pa-editor@example.test", "editor"), role: "editor" };
    agentA = { id: await mk("pa-agent-a@example.test", "agent"), role: "agent" };
    agentB = { id: await mk("pa-agent-b@example.test", "agent"), role: "agent" };
    customer = { id: await mk("pa-customer@example.test", "user"), role: "user" };
    projectId = Number((await db.execute("INSERT INTO projects (slug, name, is_published) VALUES ('pa-tower', 'PA Tower', 1)")).insertId);
    draftId = Number((await db.execute("INSERT INTO projects (slug, name, is_published) VALUES ('pa-draft', 'PA Draft', 0)")).insertId);
  }, 300_000);

  afterAll(async () => {
    await db?.pool().end();
  });

  /** A browser that accepted analytics cookies (lib/consent-shared): the visitor cookie may be set. */
  const consented = () => new Map([["vp_consent", "v1.a1.p0"]]);

  beforeEach(() => {
    state.headers = { host: HOST, origin: `http://${HOST}`, "sec-fetch-site": "same-origin", "user-agent": CHROME, "x-forwarded-for": "198.51.100.7" };
    state.cookies = consented();
    state.user = null;
  });

  const beacon = async (id: number) => {
    const req = new Request(`http://${HOST}/api/track/project-view`, { method: "POST", headers: state.headers, body: `p=${id}` });
    return (await (await route.POST(req as never)).json()) as { counted: boolean; reason?: string };
  };
  const today = async (id = projectId) =>
    (await db.query<{ views: number; unique_visitors: number; signed_in_visitors: number }>(
      "SELECT views, unique_visitors, signed_in_visitors FROM project_view_daily WHERE project_id = ?", [id],
    ))[0] ?? { views: 0, unique_visitors: 0, signed_in_visitors: 0 };

  it("counts anonymous views and daily-unique visitors via the visitor cookie", async () => {
    expect(await beacon(projectId)).toEqual({ counted: true, reason: "unique" });
    const vid = state.cookies.get("vp_vid");
    expect(vid).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(await beacon(projectId)).toEqual({ counted: true, reason: "repeat" }); // same browser, same day
    state.cookies = consented(); // another browser
    expect((await beacon(projectId)).reason).toBe("unique");
    expect(await today()).toMatchObject({ views: 3, unique_visitors: 2, signed_in_visitors: 0 });
    // No IP or User-Agent is stored: only 16-byte hashes in the seen-set.
    const seen = await db.query<{ len: number }>("SELECT LENGTH(visitor_hash) len FROM project_view_seen WHERE project_id = ?", [projectId]);
    expect(seen.map((r) => Number(r.len))).toEqual([16, 16]);
  });

  it("without analytics consent counts the view in the aggregate only, sets no visitor cookie and removes an old one", async () => {
    const before = await today();
    state.cookies = new Map([["vp_consent", "v1.a0.p1"], ["vp_vid", "AAAAAAAAAAAAAAAAAAAAAA"]]);
    expect(await beacon(projectId)).toEqual({ counted: true, reason: "aggregate" });
    expect(state.cookies.has("vp_vid")).toBe(false);
    state.cookies = new Map(); // no choice made yet: same as refused
    expect(await beacon(projectId)).toEqual({ counted: true, reason: "aggregate" });
    expect(state.cookies.has("vp_vid")).toBe(false);
    expect(await today()).toMatchObject({ views: before.views + 2, unique_visitors: before.unique_visitors });
  });

  it("counts a signed-in customer as signed in, and never counts staff, bots, cross-site requests or drafts", async () => {
    const before = await today();
    state.user = customer;
    expect((await beacon(projectId)).reason).toBe("unique");
    expect((await beacon(projectId)).reason).toBe("repeat");
    for (const staff of [agentA, editor, admin]) {
      state.user = staff;
      expect(await beacon(projectId)).toEqual({ counted: false, reason: "staff" });
    }
    state.user = null;
    state.headers["user-agent"] = "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)";
    expect(await beacon(projectId)).toEqual({ counted: false, reason: "bot" });
    state.headers["user-agent"] = CHROME;
    state.headers.origin = "https://evil.example";
    state.headers["sec-fetch-site"] = "cross-site";
    expect(await beacon(projectId)).toEqual({ counted: false, reason: "cross_site" });
    state.headers.origin = `http://${HOST}`;
    state.headers["sec-fetch-site"] = "same-origin";
    state.headers["sec-purpose"] = "prefetch";
    expect(await beacon(projectId)).toEqual({ counted: false, reason: "prefetch" });
    delete state.headers["sec-purpose"];
    expect(await beacon(draftId)).toEqual({ counted: false, reason: "unknown_project" });
    expect(await beacon(99_999_999)).toEqual({ counted: false, reason: "unknown_project" });
    const after = await today();
    expect(after.views - before.views).toBe(2);
    expect(after.unique_visitors - before.unique_visitors).toBe(1);
    expect(after.signed_in_visitors - before.signed_in_visitors).toBe(1);
    expect((await today(draftId)).views).toBe(0);
  });

  const freshProject = async (slug: string) =>
    Number((await db.execute("INSERT INTO projects (slug, name, is_published) VALUES (?, ?, 1)", [slug, slug])).insertId);
  const freshCustomer = async (email: string) =>
    ({ id: Number((await db.execute("INSERT INTO users (email, role) VALUES (?, 'user')", [email])).insertId), role: "user" as const });
  const seenRows = async (id: number) => (await db.query<{ n: number }>("SELECT COUNT(*) n FROM project_view_seen WHERE project_id = ?", [id]))[0].n;

  it("counts one browser once a day when the visitor signs in mid-visit", async () => {
    const p = await freshProject("pa-signin");
    const c = await freshCustomer("pa-signin@example.test");
    expect((await beacon(p)).reason).toBe("unique"); // anonymous: cookie set
    expect((await beacon(p)).reason).toBe("repeat");
    state.user = c; // signs in; the cookie is kept
    expect(await beacon(p)).toEqual({ counted: true, reason: "repeat" });
    expect((await beacon(p)).reason).toBe("repeat");
    expect(await today(p)).toMatchObject({ views: 4, unique_visitors: 1, signed_in_visitors: 1 });
    state.user = null; // signs out again: still the same browser
    expect((await beacon(p)).reason).toBe("repeat");
    expect(await today(p)).toMatchObject({ views: 5, unique_visitors: 1, signed_in_visitors: 1 });
  });

  it("sets the visitor cookie for signed-in customers and links their cookie-less first beacon to it", async () => {
    const p = await freshProject("pa-cookieless");
    const c = await freshCustomer("pa-cookieless@example.test");
    state.user = c;
    expect((await beacon(p)).reason).toBe("unique"); // keyed by user id; cookie issued
    expect(state.cookies.get("vp_vid")).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect((await beacon(p)).reason).toBe("repeat"); // now keyed by the cookie
    state.cookies = consented(); // cookies blocked / cleared: user key again, still the same visitor
    expect((await beacon(p)).reason).toBe("repeat");
    expect(await today(p)).toMatchObject({ views: 3, unique_visitors: 1, signed_in_visitors: 1 });
  });

  it("keeps signed_in_visitors <= unique_visitors when two accounts share one browser", async () => {
    const p = await freshProject("pa-shared");
    const a = await freshCustomer("pa-shared-a@example.test");
    const b = await freshCustomer("pa-shared-b@example.test");
    expect((await beacon(p)).reason).toBe("unique");
    state.user = a;
    await beacon(p);
    state.user = b;
    await beacon(p);
    await beacon(p);
    const r = await today(p);
    expect(r).toMatchObject({ views: 4, unique_visitors: 1, signed_in_visitors: 1 });
  });

  it("counts Do Not Track / Global Privacy Control visits as views only: no cookie, no visitor hash", async () => {
    const p = await freshProject("pa-privacy");
    for (const extra of [{ dnt: "1" }, { "sec-gpc": "1" }] as Record<string, string>[]) {
      state.cookies = consented();
      Object.assign(state.headers, extra);
      expect(await beacon(p)).toEqual({ counted: true, reason: "aggregate" });
      expect(await beacon(p)).toEqual({ counted: true, reason: "aggregate" });
      expect(state.cookies.has("vp_vid")).toBe(false);
      for (const k of Object.keys(extra)) delete state.headers[k];
    }
    // The page's own signal (navigator.globalPrivacyControl), and an existing cookie is not read either.
    state.cookies = new Map([["vp_vid", "AbCdEfGhIjKlMnOpQrSt_-"]]);
    const req = new Request(`http://${HOST}/api/track/project-view`, { method: "POST", headers: state.headers, body: `p=${p}&np=1` });
    expect(await (await route.POST(req as never)).json()).toEqual({ counted: true, reason: "aggregate" });
    state.user = await freshCustomer("pa-privacy@example.test");
    state.headers["sec-gpc"] = "1";
    expect((await beacon(p)).reason).toBe("aggregate");
    expect(await today(p)).toMatchObject({ views: 6, unique_visitors: 0, signed_in_visitors: 0 });
    expect(await seenRows(p)).toBe(0);
  });

  it("prunes earlier days from the seen-set but keeps the daily aggregate", async () => {
    await db.execute("INSERT INTO project_view_seen (day, project_id, visitor_hash) VALUES ('2020-01-01', ?, UNHEX(REPEAT('ab', 16)))", [projectId]);
    await db.execute("INSERT INTO project_view_daily (project_id, day, views, unique_visitors) VALUES (?, '2020-01-01', 9, 4)", [projectId]);
    globalThis.__vpViewsPrunedDay = undefined;
    await views.recordProjectView(projectId, "c:prune-check-visitor-01", null);
    await new Promise((r) => setTimeout(r, 300));
    expect((await db.query<{ n: number }>("SELECT COUNT(*) n FROM project_view_seen WHERE day < CURDATE() - INTERVAL 2 DAY"))[0].n).toBe(0);
    expect((await db.query<{ views: number }>("SELECT views FROM project_view_daily WHERE project_id = ? AND day = '2020-01-01'", [projectId]))[0].views).toBe(9);
    const stats = await views.projectViewStats(projectId);
    expect(stats.totals[7].views).toBe(8); // 3 + 2 + 2 (no consent) from the tests above + 1 here; the 2020 row is outside the windows
    expect(stats.allTime.views).toBe(17);
    expect(stats.allTime.since).toBe("2020-01-01");
    expect(stats.daily).toHaveLength(30);
    expect(stats.weekly).toHaveLength(13);
  });

  const form = (o: Record<string, string>) => {
    const f = new FormData();
    for (const [k, v] of Object.entries(o)) f.set(k, v);
    return f;
  };

  it("adds a lead for this project through the CRM (editors and admins only), with buyer dedupe and a starting stage", async () => {
    state.user = agentA;
    expect(await actions.addProjectLeadAction({}, form({ projectId: String(projectId), name: "Agent Try", phone: "9820000001", source: "walk_in", stage: "new_lead" })))
      .toMatchObject({ ok: false });

    state.user = editor;
    const bad = await actions.addProjectLeadAction({}, form({ projectId: String(projectId), name: "X", source: "nope", stage: "won" }));
    expect(bad.ok).toBe(false);
    expect(Object.keys(bad.fieldErrors ?? {})).toEqual(expect.arrayContaining(["name", "source", "stage"]));
    expect((await actions.addProjectLeadAction({}, form({ projectId: String(projectId), name: "No Contact", source: "walk_in", stage: "new_lead" }))).fieldErrors)
      .toHaveProperty("phone");

    const r1 = await actions.addProjectLeadAction({}, form({
      projectId: String(projectId), name: "Walk In Buyer", phone: "+91 98200 22222", source: "walk_in", stage: "site_visit", note: "Wants 2 BHK", assignedTo: String(agentA.id),
    }));
    expect(r1).toMatchObject({ ok: true });
    expect(r1.message).toMatch(/Site visit scheduled/);
    const [lead] = await db.query<{ id: number; project_id: number; stage: string; lead_source: string; assigned_to: number; buyer_id: number; message: string }>(
      "SELECT id, project_id, stage, lead_source, assigned_to, buyer_id, message FROM enquiries WHERE name = 'Walk In Buyer'",
    );
    expect(lead).toMatchObject({ project_id: projectId, stage: "site_visit", lead_source: "walk_in", assigned_to: agentA.id, message: "Wants 2 BHK" });
    const hist = await db.query<{ from_stage: string | null; to_stage: string }>("SELECT from_stage, to_stage FROM lead_stage_history WHERE enquiry_id = ? ORDER BY id", [lead.id]);
    expect(hist).toEqual([{ from_stage: null, to_stage: "new_lead" }, { from_stage: "new_lead", to_stage: "site_visit" }]);
    const audits = await db.query<{ action: string }>("SELECT action FROM audit_log WHERE entity_type = 'enquiry' AND entity_id = ? ORDER BY id", [String(lead.id)]);
    expect(audits.map((a) => a.action)).toEqual(["crm.lead.create", "crm.lead.stage"]);
    expect((await db.query<{ n: number }>("SELECT COUNT(*) n FROM enquiry_events WHERE enquiry_id = ?", [lead.id]))[0].n).toBeGreaterThanOrEqual(3);
    expect((await db.query<{ relation: string }>("SELECT relation FROM buyer_projects WHERE buyer_id = ? AND project_id = ?", [lead.buyer_id, projectId]))[0].relation).toBe("interested");

    // Same phone, different format: the buyer is reused (the lead takes the existing buyer's name, as in createLead).
    state.user = admin;
    expect(await actions.addProjectLeadAction({}, form({ projectId: String(projectId), name: "Walk In Again", phone: "9820022222", source: "phone", stage: "new_lead" })))
      .toMatchObject({ ok: true });
    const [again] = await db.query<{ buyer_id: number; assigned_to: number | null }>("SELECT buyer_id, assigned_to FROM enquiries WHERE lead_source = 'phone' AND project_id = ?", [projectId]);
    expect(again.buyer_id).toBe(lead.buyer_id);
    expect(again.assigned_to).toBeNull();
  });

  it("projectAudience follows CRM scoping: agents count only their own leads, shortlists are project-wide", async () => {
    await db.execute("INSERT INTO saved_projects (user_id, project_id) VALUES (?, ?), (?, ?)", [customer.id, projectId, editor.id, projectId]);
    const all = await audience.projectAudience(editor, projectId);
    expect(all.leads.total).toBe(2);
    expect(all.leads.byStage.site_visit).toBe(1);
    expect(all.leads.byStage.new_lead).toBe(1);
    expect(all.leads.thisMonth).toBe(2);
    expect(Object.fromEntries(all.leads.bySource.map((s) => [s.source, s.n]))).toEqual({ walk_in: 1, phone: 1 });
    expect(all.saved.total).toBe(1); // staff shortlists are not "customers"
    expect(all.buyers.total).toBe(1);
    expect(all.recent.map((r) => r.lead_source)).toEqual(["phone", "walk_in"]); // newest first

    const a = await audience.projectAudience(agentA, projectId);
    expect(a.leads.total).toBe(1);
    expect(a.recent.map((r) => r.lead_source)).toEqual(["walk_in"]);
    expect(a.saved.total).toBe(1);
    const b = await audience.projectAudience(agentB, projectId);
    expect(b.leads.total).toBe(0);
    expect(b.recent).toEqual([]);
    expect(b.buyers.total).toBe(0);
  });
});
