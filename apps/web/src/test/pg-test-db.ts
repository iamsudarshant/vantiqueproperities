/**
 * Integration-test database helper (PostgreSQL).
 *
 * Integration tests run only when TEST_DATABASE_URL is set; its database name must end with _test.
 * `resetTestDatabase` empties that database (drops and recreates the public schema) and applies every
 * migration in db/migrations, so each test file starts from the real production schema.
 *
 *   TEST_DATABASE_URL=postgres://vpapp:vpapp_local@127.0.0.1:5433/vpapp_test npm test
 */
import { execFileSync } from "node:child_process";
import path from "node:path";
import pg from "pg";

export function assertTestDatabaseUrl(url: string | undefined): string {
  if (!url) throw new Error("TEST_DATABASE_URL is not set");
  if (!/^postgres(ql)?:\/\//.test(url)) throw new Error("TEST_DATABASE_URL must start with postgres://");
  const name = new URL(url).pathname.slice(1);
  if (!/_test$/.test(name)) throw new Error("TEST_DATABASE_URL database must end with _test");
  return url;
}

/** Empty the test database and apply all migrations. */
export async function resetTestDatabase(url: string | undefined): Promise<void> {
  const u = assertTestDatabaseUrl(url);
  const c = new pg.Client({ connectionString: u });
  await c.connect();
  try {
    await c.query("DROP SCHEMA IF EXISTS public CASCADE");
    await c.query("CREATE SCHEMA public");
  } finally {
    await c.end();
  }
  execFileSync(process.execPath, [path.join("node_modules", "tsx", "dist", "cli.mjs"), "scripts/migrate.ts"], {
    env: { ...process.env, DATABASE_URL: u },
    stdio: "pipe",
  });
}
