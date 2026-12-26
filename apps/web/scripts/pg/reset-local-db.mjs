#!/usr/bin/env node
/**
 * Drop and recreate the public schema of a LOCAL PostgreSQL database (dev/test only).
 *   node scripts/pg/reset-local-db.mjs postgres://vpapp:vpapp_local@127.0.0.1:5433/vpapp_test
 * Refuses any host other than localhost/127.0.0.1/::1.
 */
import pg from "pg";

const url = process.argv[2] || process.env.DATABASE_URL;
if (!url) throw new Error("usage: reset-local-db.mjs <postgres-url>");
const host = new URL(url).hostname;
if (!["localhost", "127.0.0.1", "::1", "[::1]"].includes(host)) {
  console.error(`Refusing to reset non-local database host "${host}".`);
  process.exit(1);
}
const c = new pg.Client({ connectionString: url });
await c.connect();
await c.query("DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;");
await c.end();
console.log(`reset ${new URL(url).pathname.slice(1)}`);
