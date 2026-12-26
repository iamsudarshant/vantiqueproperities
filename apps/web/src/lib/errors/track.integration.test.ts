/** Error tracking against a real test database (TEST_DATABASE_URL, recreated): grouping, reopening, resolve. */
import { resetTestDatabase } from "@/test/pg-test-db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const TEST_URL = process.env.TEST_DATABASE_URL;

describe.skipIf(!TEST_URL)("app_errors (integration)", () => {
  let db: typeof import("../db");
  beforeAll(async () => {
    await resetTestDatabase(TEST_URL);
    process.env.DATABASE_URL = TEST_URL;
    process.env.AUTH_SECRET ??= "integration-test-secret-0123456789abcdef";
    db = await import("../db");
  }, 180_000);
  afterAll(async () => {
    await db?.pool().end();
  });

  it("groups repeats, counts them and reopens a resolved group", async () => {
    const { recordError } = await import("./track");
    const stack = "Error\n    at x (/app/src/lib/x.ts:1:1)";
    await recordError({ source: "server", message: "Row 1 failed", stack, path: "/a" });
    await recordError({ source: "server", message: "Row 2 failed", stack, path: "/b" });
    await recordError({ source: "client", message: "TypeError: y is undefined", path: "/c" });
    const rows = await db.query<{ source: string; occurrences: number; path: string }>("SELECT source, occurrences, path FROM app_errors ORDER BY source");
    expect(rows.map((r) => [r.source, Number(r.occurrences), r.path])).toEqual([["client", 1, "/c"], ["server", 2, "/b"]]);
    await db.execute("UPDATE app_errors SET resolved_at = utc_timestamp() WHERE source = 'server'");
    await recordError({ source: "server", message: "Row 3 failed", stack, path: "/d" });
    const [s] = await db.query<{ resolved_at: string | null; occurrences: number }>("SELECT resolved_at, occurrences FROM app_errors WHERE source = 'server'");
    expect(s.resolved_at).toBeNull();
    expect(Number(s.occurrences)).toBe(3);
  });
});
