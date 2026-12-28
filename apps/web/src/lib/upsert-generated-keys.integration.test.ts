/**
 * Upserts whose unique key includes a generated column (public_access_rules.scope_id, media_source_candidates.url_hash)
 * need a conflict hint on Postgres: the INSERT never names the generated column, so pg-compat cannot infer the target.
 * Runs only with TEST_DATABASE_URL (database name must end with _test; it is recreated).
 */
import { resetTestDatabase } from "@/test/pg-test-db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const TEST_URL = process.env.TEST_DATABASE_URL;
const HEADER =
  "rera_id,project_name,promoter_name,project_type,status,district,taluka,pincode,registration_date,original_completion,proposed_completion,total_units,as_of";

describe.skipIf(!TEST_URL)("upserts on generated unique keys (integration)", () => {
  let db: typeof import("./db");
  let projectId = 0;
  let adminId = 0;

  beforeAll(async () => {
    await resetTestDatabase(TEST_URL);
    process.env.DATABASE_URL = TEST_URL;
    process.env.AUTH_SECRET ??= "integration-test-secret-0123456789abcdef";
    const run = await import("./importer/run");
    const csv = [HEADER, "P51800097771,UPSERT TOWER,TEST DEVELOPERS PRIVATE LIMITED,Residential / Group Housing,ongoing,Thane,Thane,400601,2024-01-15,2027-12-31,2027-12-31,100,2026-11-14"];
    const { importId } = await run.stageImport(Buffer.from(csv.join("\n")), "upsert.csv", null);
    await run.publishImport(importId, null);
    db = await import("./db");
    projectId = Number((await db.query<{ id: number }>("SELECT id FROM projects WHERE seed_rera_id = 'P51800097771'"))[0].id);
    await db.execute("INSERT INTO users (email, role) VALUES ('upsert-admin@example.test', 'admin')");
    adminId = Number((await db.query<{ id: number }>("SELECT id FROM users WHERE email = 'upsert-admin@example.test'"))[0].id);
  }, 180_000);

  afterAll(async () => {
    await db?.pool().end();
  });

  it("sets, flips and resets a global and a per-project access rule", async () => {
    const { setAccessRule, resetAccessRule } = await import("./access");
    for (const scope of [null, projectId]) {
      expect(await setAccessRule(adminId, scope, "m-land", true)).toBe(true);
      expect(await setAccessRule(adminId, scope, "m-land", true)).toBe(false); // no change
      expect(await setAccessRule(adminId, scope, "m-land", false)).toBe(true); // update via the upsert
      const rows = await db.query<{ is_public: number }>(
        "SELECT is_public FROM public_access_rules WHERE scope_id = ? AND target_key = 'm-land'", [scope ?? 0],
      );
      expect(rows.map((r) => Number(r.is_public))).toEqual([0]);
      expect(await resetAccessRule(adminId, scope, "m-land")).toBe(true);
    }
  });

  it("records a refused media candidate once per project and image URL", async () => {
    const { recordRefusal } = await import("./media-sources/store");
    const refusal = {
      projectId, source: "openverse" as const, imageUrl: "https://example.test/a.jpg", pageUrl: null,
      reason: "first", matchBasis: "name", matchRef: null,
    };
    await recordRefusal(refusal, null as unknown as number);
    await recordRefusal({ ...refusal, reason: "second" }, null as unknown as number);
    const rows = await db.query<{ status_reason: string }>(
      "SELECT status_reason FROM media_source_candidates WHERE project_id = ?", [projectId],
    );
    expect(rows.map((r) => r.status_reason)).toEqual(["second"]);
  });
});
