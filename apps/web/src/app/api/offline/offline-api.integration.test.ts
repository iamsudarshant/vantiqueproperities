/**
 * Offline app API against a real test database (runs only with TEST_DATABASE_URL; the database name must end with _test
 * and is RECREATED). Covers: staff-only login, bearer auth, idempotent sync of prices / possession / walk-in leads with
 * "op:" references, the change feed carrying staff-only fields, the leads list, CORS preflight and device revocation.
 */
import { resetTestDatabase } from "@/test/pg-test-db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const TEST_URL = process.env.TEST_DATABASE_URL;

vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-forwarded-for": "203.0.113.7" }), cookies: async () => ({ get: () => undefined, set: () => {}, delete: () => {} }) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn(), unstable_cache: (fn: unknown) => fn }));

const BASE = "http://localhost:3000/api/offline";
const ORIGIN = "https://localhost";

describe.skipIf(!TEST_URL)("offline sync API (integration)", () => {
  let db: typeof import("@/lib/db");
  let routes: {
    login: typeof import("./login/route"); me: typeof import("./me/route"); sync: typeof import("./sync/route");
    changes: typeof import("./changes/route"); leads: typeof import("./leads/route"); logout: typeof import("./logout/route");
  };
  let projectId = 0;
  let agentId = 0;

  beforeAll(async () => {
    const name = new URL(TEST_URL!).pathname.slice(1);
    if (!/_test$/.test(name) || /e2e/.test(name)) throw new Error("TEST_DATABASE_URL must be a throwaway *_test database (not the e2e one)");
    await resetTestDatabase(TEST_URL);
    process.env.DATABASE_URL = TEST_URL;
    process.env.AUTH_SECRET ??= "integration-test-secret-0123456789abcdef";
    db = await import("@/lib/db");
    const { hashMpin } = await import("@/lib/mpin");
    const hash = await hashMpin("482913");
    agentId = (await db.execute("INSERT INTO users (email, full_name, role, mpin_hash) VALUES ('agent@example.test', 'Asha Agent', 'agent', ?)", [hash])).insertId;
    await db.execute("INSERT INTO users (email, role, mpin_hash) VALUES ('buyer@example.test', 'user', ?)", [hash]);
    projectId = (await db.execute("INSERT INTO projects (slug, name, derived_status, is_published) VALUES ('offline-it-tower', 'OFFLINE IT TOWER', 'ongoing', 1)")).insertId;
    routes = {
      login: await import("./login/route"), me: await import("./me/route"), sync: await import("./sync/route"),
      changes: await import("./changes/route"), leads: await import("./leads/route"), logout: await import("./logout/route"),
    };
  }, 240_000);

  afterAll(async () => {
    await db?.pool().end();
  });

  const post = (url: string, body: unknown, token?: string) =>
    new Request(url, { method: "POST", headers: { "content-type": "application/json", origin: ORIGIN, ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
  const get = (url: string, token?: string) => new Request(url, { headers: { origin: ORIGIN, ...(token ? { authorization: `Bearer ${token}` } : {}) } });
  const login = async (identifier: string, mpin = "482913") => routes.login.POST(post(`${BASE}/login`, { identifier, mpin, deviceName: "Test tablet" }));

  let token = "";

  it("answers the CORS preflight for the app origin only", async () => {
    const ok = routes.sync.OPTIONS(new Request(`${BASE}/sync`, { method: "OPTIONS", headers: { origin: ORIGIN } }));
    expect(ok.headers.get("access-control-allow-origin")).toBe(ORIGIN);
    const bad = routes.sync.OPTIONS(new Request(`${BASE}/sync`, { method: "OPTIONS", headers: { origin: "https://evil.example" } }));
    expect(bad.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("refuses buyers and wrong PINs, signs staff in", async () => {
    expect((await login("buyer@example.test")).status).toBe(401);
    expect((await login("agent@example.test", "111111")).status).toBe(401);
    const r = await login("agent@example.test");
    expect(r.status).toBe(200);
    const b = (await r.json()) as { token: string; user: { role: string; name: string } };
    expect(b.token).toMatch(/^vpo_/);
    expect(b.user).toMatchObject({ role: "agent", name: "Asha Agent" });
    token = b.token;
    const [row] = await db.query<{ token_hash: string }>("SELECT token_hash FROM offline_devices WHERE user_id = ?", [agentId]);
    expect(row.token_hash).not.toContain(token.slice(4, 20)); // only a keyed hash is stored
  });

  it("needs a valid bearer token", async () => {
    expect((await routes.me.GET(get(`${BASE}/me`))).status).toBe(401);
    const r = await routes.me.GET(get(`${BASE}/me`, token));
    expect(r.status).toBe(200);
    expect(((await r.json()) as { user: { id: number } }).user.id).toBe(agentId);
  });

  let cursor = 0;
  it("syncs a configuration with asking + sellable price, then updates it via an op: reference", async () => {
    cursor = Number((await db.query<{ s: number | null }>("SELECT MAX(seq) s FROM project_changes"))[0].s ?? 0);
    const ops = [
      { opId: "it-cfg-1", type: "config.add", at: "2026-12-16T10:00:00Z", data: { projectId, unitType: "1BHK", askingPrice: 11_000_000, sellablePrice: 10_100_000 } },
      { opId: "it-cfg-2", type: "config.update", data: { configId: "op:it-cfg-1", unitType: "1BHK", askingPrice: 11_500_000, sellablePrice: 10_100_000 } },
      { opId: "it-pos-1", type: "project.possession", data: { projectId, possessionDate: "2027-06-30", softPossessionDate: "2027-03-31" } },
      { opId: "it-bad-1", type: "config.add", data: { projectId, unitType: "2BHK", sellablePrice: 17_200_000 } },
    ];
    const r = await routes.sync.POST(post(`${BASE}/sync`, { ops }, token));
    expect(r.status).toBe(200);
    const { results } = (await r.json()) as { results: { opId: string; ok: boolean; id?: number; retry?: boolean; error?: string }[] };
    expect(results.slice(0, 3).every((x) => x.ok)).toBe(true);
    expect(results[3]).toMatchObject({ ok: false, retry: false });
    expect(results[3].error).toMatch(/asking price/);
    const [cfg] = await db.query<{ asking_price_inr: number; sellable_price_inr: number; price_min_inr: number }>(
      "SELECT asking_price_inr, sellable_price_inr, price_min_inr FROM project_configurations WHERE id = ?", [results[0].id],
    );
    expect(cfg).toMatchObject({ asking_price_inr: 11_500_000, sellable_price_inr: 10_100_000, price_min_inr: 11_500_000 });

    // Replaying the same ops (e.g. the response was lost) changes nothing and returns the same ids.
    const again = (await (await routes.sync.POST(post(`${BASE}/sync`, { ops: ops.slice(0, 1) }, token))).json()) as { results: { id: number }[] };
    expect(again.results[0].id).toBe(results[0].id);
    expect(Number((await db.query<{ n: number }>("SELECT COUNT(*) n FROM project_configurations WHERE project_id = ?", [projectId]))[0].n)).toBe(1);
  });

  it("serves the change feed with staff-only prices and possession dates", async () => {
    const r = await routes.changes.GET(get(`${BASE}/changes?after=${cursor}`, token));
    expect(r.status).toBe(200);
    const b = (await r.json()) as { cursor: number; projects: { id: number; removed: boolean; index?: { ap: number | null }; detail?: { staff: Record<string, unknown> } }[] };
    const p = b.projects.find((x) => x.id === projectId);
    expect(p?.removed).toBe(false);
    expect(p?.index?.ap).toBe(11_500_000);
    expect(JSON.stringify(p?.detail?.staff)).toContain("10100000");
    expect(p?.detail?.staff).toMatchObject({ possessionDate: "2027-06-30", softPossessionDate: "2027-03-31" });
    expect(b.cursor).toBeGreaterThan(cursor);
    const empty = (await (await routes.changes.GET(get(`${BASE}/changes?after=${b.cursor}`, token))).json()) as { projects: unknown[] };
    expect(empty.projects).toEqual([]);
  });

  it("lets an agent log a walk-in lead with a contact and follow-up, then lists it", async () => {
    const ops = [
      { opId: "it-lead-1", type: "lead.create", data: { name: "Ravi Buyer", phone: "9876543210", projectId, notes: "Walk-in at site" } },
      { opId: "it-lead-2", type: "lead.contact", data: { leadId: "op:it-lead-1", method: "meeting", outcome: "interested", contactedAt: new Date(Date.now() - 3600_000).toISOString() } },
      { opId: "it-lead-3", type: "followup.add", data: { leadId: "op:it-lead-1", dueAt: new Date(Date.now() + 3 * 86400_000).toISOString(), type: "call" } },
    ];
    const { results } = (await (await routes.sync.POST(post(`${BASE}/sync`, { ops }, token))).json()) as { results: { ok: boolean; error?: string }[] };
    expect(results.map((x) => x.error ?? "ok")).toEqual(["ok", "ok", "ok"]);
    const r = await routes.leads.GET(get(`${BASE}/leads`, token));
    const b = (await r.json()) as { leads: { name: string; assignedTo: number }[]; options: { contactMethods: string[] } };
    expect(b.leads.find((l) => l.name === "Ravi Buyer")?.assignedTo).toBe(agentId);
    expect(b.options.contactMethods.length).toBeGreaterThan(0);
  });

  it("signs the device out on logout (token no longer works)", async () => {
    expect((await routes.logout.POST(post(`${BASE}/logout`, {}, token))).status).toBe(200);
    expect((await routes.me.GET(get(`${BASE}/me`, token))).status).toBe(401);
  });
});
