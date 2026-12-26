/**
 * SQL migration runner for PostgreSQL.
 * Applies db/migrations/*.sql in filename order, once each, tracked in schema_migrations.
 * Each migration runs in its own transaction: a failed migration leaves nothing half-applied.
 *
 *   npm run db:migrate              apply pending migrations
 *   npm run db:migrate -- --status
 *   npm run db:migrate -- --to=008  apply pending migrations up to and including 008_* only
 *
 * Reads DATABASE_URL from the environment (or apps/web/.env.local).
 * The MySQL-era migrations are kept for reference in db/legacy-mysql/ and are not run.
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, existsSync } from "node:fs";
import path from "node:path";
import pg from "pg";
import { sslFromEnv } from "../src/lib/pg-compat";

const ROOT = path.resolve(__dirname, "..", "..", "..");
const MIGRATIONS_DIR = path.join(ROOT, "db", "migrations");

function loadEnvFile(file: string) {
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}

async function main() {
  loadEnvFile(path.resolve(__dirname, "..", ".env.local"));
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set (see apps/web/.env.example)");
  if (!/^postgres(ql)?:\/\//.test(url)) throw new Error("DATABASE_URL must start with postgres://");

  const client = new pg.Client({ connectionString: url, ssl: sslFromEnv() });
  await client.connect();
  await client.query("SET TIME ZONE 'UTC'");
  await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
    filename   varchar(200) PRIMARY KEY,
    checksum   varchar(64)  NOT NULL,
    applied_at timestamp(0) NOT NULL DEFAULT (now() AT TIME ZONE 'UTC')
  )`);

  const { rows } = await client.query<{ filename: string; checksum: string }>(
    "SELECT filename, checksum FROM schema_migrations",
  );
  const applied = new Map(rows.map((r) => [r.filename, r.checksum]));
  const files = readdirSync(MIGRATIONS_DIR).filter((f) => /^\d{3}_.+\.sql$/.test(f)).sort();

  const statusOnly = process.argv.includes("--status");
  const toArg = process.argv.find((a) => a.startsWith("--to="))?.slice(5);
  if (toArg !== undefined && !/^\d{3}$/.test(toArg)) throw new Error("--to expects a 3-digit migration number, e.g. --to=008");
  let pending = 0;
  for (const file of files) {
    const sql = readFileSync(path.join(MIGRATIONS_DIR, file), "utf8");
    const checksum = createHash("sha256").update(sql).digest("hex");
    const prev = applied.get(file);
    if (prev) {
      if (prev !== checksum) console.warn(`! ${file} changed after being applied (checksum mismatch) — create a new migration instead`);
      else if (statusOnly) console.log(`✓ ${file}`);
      continue;
    }
    if (toArg && file.slice(0, 3) > toArg) {
      console.log(`… ${file} (pending, skipped: after --to=${toArg})`);
      continue;
    }
    pending++;
    if (statusOnly) { console.log(`… ${file} (pending)`); continue; }
    process.stdout.write(`→ applying ${file} ... `);
    try {
      await client.query("BEGIN");
      await client.query(sql);
      await client.query("INSERT INTO schema_migrations (filename, checksum) VALUES ($1, $2)", [file, checksum]);
      await client.query("COMMIT");
    } catch (e) {
      await client.query("ROLLBACK").catch(() => {});
      console.log("FAILED (rolled back)");
      throw e;
    }
    console.log("done");
  }
  if (!pending) console.log("No pending migrations.");
  await client.end();
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
