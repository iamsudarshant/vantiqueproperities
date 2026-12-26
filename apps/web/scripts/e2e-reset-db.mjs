// Recreates the disposable E2E database (PostgreSQL) and applies all migrations.
// Runs as part of Playwright's webServer command, BEFORE the server starts
// (Playwright starts webServer before globalSetup, so resetting there would race the running server).
//   DATABASE_URL=postgres://vpapp:vpapp_local@127.0.0.1:5433/vpapp_e2e_test node scripts/e2e-reset-db.mjs
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is required");
if (!/^postgres(ql)?:\/\//.test(url)) throw new Error("DATABASE_URL must start with postgres://");
const db = decodeURIComponent(new URL(url).pathname.slice(1));
if (!/^[A-Za-z0-9_]+_test$/.test(db)) throw new Error(`Refusing to reset '${db}': E2E database name must end with _test`);

// Create the database on first use (via the server's maintenance database).
const admin = new URL(url);
admin.pathname = "/postgres";
const ac = new pg.Client({ connectionString: admin.toString() });
await ac.connect();
try {
  const { rowCount } = await ac.query("SELECT 1 FROM pg_database WHERE datname = $1", [db]);
  if (!rowCount) await ac.query(`CREATE DATABASE "${db}"`);
} finally {
  await ac.end();
}

// Empty it by recreating the schema (works even while an old connection lingers, unlike DROP DATABASE).
const c = new pg.Client({ connectionString: url });
await c.connect();
try {
  await c.query("DROP SCHEMA IF EXISTS public CASCADE");
  await c.query("CREATE SCHEMA public");
} finally {
  await c.end();
}

execFileSync(process.execPath, [path.join(root, "node_modules", "tsx", "dist", "cli.mjs"), path.join(root, "scripts", "migrate.ts")], {
  cwd: root,
  env: process.env,
  stdio: "inherit",
});
console.log(`E2E database ${db} reset and migrated.`);
