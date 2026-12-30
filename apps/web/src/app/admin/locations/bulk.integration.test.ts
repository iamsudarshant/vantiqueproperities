/**
 * Bulk review against a real test database (runs only with TEST_DATABASE_URL; the database name must end with _test
 * and is recreated). Bulk approve over 3 location candidates must:
 *  - go through approveCandidate for each (per-item audit rows `location.approve_candidate` + provenance),
 *  - write ONE summary audit row `bulk.approve` with counts, filter and actor,
 *  - skip, not bypass, an item the single action would refuse (verified location).
 */
import { resetTestDatabase } from "@/test/pg-test-db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const TEST_URL = process.env.TEST_DATABASE_URL;

const actor = vi.hoisted(() => ({ id: 0 }));
vi.mock("@/lib/authz", () => ({ assertRole: vi.fn(async () => ({ id: actor.id, email: "bulk-admin@example.test", fullName: null, role: "admin" })) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

describe.skipIf(!TEST_URL)("bulk location review (integration)", () => {
  let db: typeof import("@/lib/db");
  let actions: typeof import("./actions");

  beforeAll(async () => {
    await resetTestDatabase(TEST_URL);
    process.env.DATABASE_URL = TEST_URL;
    process.env.AUTH_SECRET ??= "integration-test-secret-0123456789abcdef";
    db = await import("@/lib/db");
    actions = await import("./actions");
    actor.id = (await db.execute("INSERT INTO users (email, role) VALUES ('bulk-admin@example.test', 'admin')")).insertId;
  }, 180_000);

  afterAll(async () => {
    await db?.pool().end();
  });

  const seed = async (n: number, opts: { verifiedIndex?: number } = {}) => {
    const [src] = await db.query<{ id: number }>("SELECT id FROM sources ORDER BY id LIMIT 1");
    const ids: number[] = [];
    for (let i = 0; i < n; i++) {
      const tag = `${Date.now()}-${i}-${Math.random().toString(36).slice(2, 8)}`;
      const pid = (await db.execute(
        "INSERT INTO projects (slug, name, derived_status, location_status) VALUES (?, ?, 'ongoing', ?)",
        [`bulk-${tag}`, `BULK TEST ${tag}`, opts.verifiedIndex === i ? "verified" : "pending"],
      )).insertId;
      ids.push((await db.execute(
        "INSERT INTO location_candidates (project_id, lat, lng, method, score, source_id, source_ref) VALUES (?, ?, ?, 'osm_name_match', 0.90, ?, ?)",
        [pid, 19.1012 + i * 0.001, 72.9034, src.id, `https://www.openstreetmap.org/way/${tag}`],
      )).insertId);
    }
    return ids;
  };
  const count = async (sql: string, params: unknown[]) => Number((await db.query<{ n: number }>(sql, params))[0].n);

  it("refuses points in the sea and rounded points", async () => {
    const ids = await seed(3);
    await db.execute("UPDATE location_candidates SET lat = 19.051026, lng = 72.493929 WHERE id = ?", [ids[0]]);
    await db.execute("UPDATE location_candidates SET lat = 19, lng = 72.9 WHERE id = ?", [ids[1]]);
    const r = await actions.bulkCandidatesAction({ mode: "ids", decision: "approve", ids });
    expect(r).toMatchObject({ done: 1, failed: 2 });
    expect(await count(`SELECT COUNT(*) n FROM projects p JOIN location_candidates c ON c.project_id = p.id WHERE c.id IN (${ids[0]},${ids[1]}) AND p.lat IS NOT NULL`, [])).toBe(0);
  });

  it("approves 3 selected candidates: 3 per-item audit rows + 1 summary row", async () => {
    const ids = await seed(3);
    const before = await count("SELECT COUNT(*) n FROM audit_log WHERE action = 'bulk.approve'", []);
    const r = await actions.bulkCandidatesAction({ mode: "ids", decision: "approve", ids });
    expect(r).toMatchObject({ ok: true, done: 3, failed: 0, remaining: 0 });
    expect(r.message).toBe("Approved 3, failed 0, remaining 0.");
    expect(await count(`SELECT COUNT(*) n FROM location_candidates WHERE status = 'approved' AND reviewed_by = ? AND id IN (${ids.join(",")})`, [actor.id])).toBe(3);
    expect(await count(
      `SELECT COUNT(*) n FROM audit_log WHERE action = 'location.approve_candidate' AND actor_id = ? AND CAST(JSON_VALUE(diff_json, '$.candidateId') AS UNSIGNED) IN (${ids.join(",")})`,
      [actor.id],
    )).toBe(3);
    expect(await count("SELECT COUNT(*) n FROM audit_log WHERE action = 'bulk.approve'", [])).toBe(before + 1);
    const [summary] = await db.query<{ actor_id: number; entity_type: string; diff_json: string }>(
      "SELECT actor_id, entity_type, diff_json FROM audit_log WHERE action = 'bulk.approve' ORDER BY id DESC LIMIT 1",
    );
    expect(Number(summary.actor_id)).toBe(actor.id);
    expect(summary.entity_type).toBe("location_candidate");
    expect(JSON.parse(summary.diff_json)).toMatchObject({ mode: "ids", decision: "approve", ok: 3, failed: 0, remaining: 0, requestedIds: 3 });
    const pids = (await db.query<{ project_id: number }>(`SELECT project_id FROM location_candidates WHERE id IN (${ids.join(",")})`)).map((x) => String(x.project_id));
    expect(await count("SELECT COUNT(*) n FROM field_provenance WHERE entity_type = 'project' AND field_name = 'location' AND is_current = 1 AND entity_id IN (?, ?, ?)", pids)).toBe(3);
  });

  it("does not bypass the single-item rule: a verified project's candidate fails and is reported", async () => {
    const ids = await seed(3, { verifiedIndex: 1 });
    const r = await actions.bulkCandidatesAction({ mode: "ids", decision: "approve", ids });
    expect(r).toMatchObject({ ok: true, done: 2, failed: 1 });
    expect(r.errors?.[0]).toContain("verified location");
    expect(await count(`SELECT COUNT(*) n FROM location_candidates WHERE status = 'pending' AND id = ?`, [ids[1]])).toBe(1);
  });

  it("'all matching' uses the filter (search) and the cursor; summary row records the filter", async () => {
    const ids = await seed(3);
    const [p] = await db.query<{ name: string }>("SELECT p.name FROM location_candidates c JOIN projects p ON p.id = c.project_id WHERE c.id = ?", [ids[2]]);
    const r = await actions.bulkCandidatesAction({ mode: "all", decision: "reject", filter: { q: p.name }, after: null });
    expect(r).toMatchObject({ ok: true, done: 1, failed: 0, remaining: 0 });
    expect(await count(`SELECT COUNT(*) n FROM location_candidates WHERE status = 'rejected' AND id = ?`, [ids[2]])).toBe(1);
    expect(await count(`SELECT COUNT(*) n FROM location_candidates WHERE status = 'pending' AND id IN (?, ?)`, [ids[0], ids[1]])).toBe(2);
    const [summary] = await db.query<{ diff_json: string }>("SELECT diff_json FROM audit_log WHERE action = 'bulk.reject' ORDER BY id DESC LIMIT 1");
    expect(JSON.parse(summary.diff_json)).toMatchObject({ mode: "all", ok: 1, filter: { q: p.name } });
  });

  it("refuses more than 1000 ids and unknown decisions without touching data", async () => {
    expect((await actions.bulkCandidatesAction({ mode: "ids", decision: "approve", ids: Array.from({ length: 1001 }, (_, i) => i + 1) })).ok).toBe(false);
    expect((await actions.bulkCandidatesAction({ mode: "ids", decision: "delete", ids: [1] })).ok).toBe(false);
  });
});
