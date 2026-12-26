// Database backup (PostgreSQL, pure Node — no pg_dump needed):
//   every table in the current schema → INSERT statements → gzip → backups/<db>-<UTC timestamp>.sql.gz,
//   keeping the newest N files.
//   npm run db:backup                 (reads DATABASE_URL from .env.local)
//   BACKUP_DIR=/var/backups/vpapp BACKUP_KEEP=30 npm run db:backup   (BACKUP_KEEP unset = keep every file)
// DATABASE_SSL=require|verify is honoured like the app does (src/lib/env.ts).
//
// The dump is data only (the schema comes from db/migrations) and is read from one consistent snapshot
// (REPEATABLE READ, like mysqldump --single-transaction). Tables are written parents-first; the file
// restores inside one transaction with FKs deferred and user triggers disabled, then resets every sequence.
// schema_migrations is included (ON CONFLICT DO NOTHING) so the restore can check the target's schema level.
//
// Restore into a freshly migrated database:
//   npm run db:restore -- <file.sql.gz> --yes            (see scripts/restore-db.mjs; --truncate to replace data)
// or with psql:  gunzip -c file.sql.gz | psql -v ON_ERROR_STOP=1 "<postgres-url>"
import { once } from "node:events";
import { chmodSync, createWriteStream, mkdirSync, readdirSync, unlinkSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createGzip } from "node:zlib";
import pg from "pg";

const FORMAT = "vpapp-backup";
const VERSION = 1;
const FETCH_ROWS = 1000; // rows per cursor fetch
const LINE_ROWS = 500; // rows per INSERT statement …
const LINE_BYTES = 1 << 20; // … or about 1 MB, whichever comes first

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is not set");
if (!/^postgres(ql)?:\/\//.test(url)) throw new Error("DATABASE_URL must start with postgres://");
const db = decodeURIComponent(new URL(url).pathname.slice(1));
if (!/^[A-Za-z0-9_]+$/.test(db)) throw new Error("Invalid database name");

const dir = path.resolve(process.env.BACKUP_DIR ?? path.join(root, "..", "..", "backups"));
// No rotation unless BACKUP_KEEP is set (never-delete rule): manual backups are kept. The daily job sets it (30).
const keep = process.env.BACKUP_KEEP ? Math.max(1, Number(process.env.BACKUP_KEEP)) : Infinity;
mkdirSync(dir, { recursive: true });
const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..*/, "").replace("T", "-");
const file = path.join(dir, `${db}-${stamp}.sql.gz`);

const ssl = process.env.DATABASE_SSL === "require" ? { rejectUnauthorized: false } : process.env.DATABASE_SSL === "verify" ? true : undefined;
// Every value comes back as PostgreSQL's own text form, which is exactly what an INSERT literal needs.
const asText = { getTypeParser: () => (v) => v };

export const ident = (s) => `"${String(s).replace(/"/g, '""')}"`;
/** SQL literal on one line: newlines and backslashes use E'' escapes so every statement is exactly one line. */
export function lit(v) {
  if (v === null || v === undefined) return "NULL";
  const s = String(v);
  if (!/[\\\n\r]/.test(s)) return `'${s.replace(/'/g, "''")}'`;
  return `E'${s.replace(/\\/g, "\\\\").replace(/'/g, "''").replace(/\n/g, "\\n").replace(/\r/g, "\\r")}'`;
}

/** Parents before children (FK order), so the file also restores where constraints are not deferrable. */
function fkOrder(tables, edges) {
  const deps = new Map(tables.map((t) => [t, new Set()]));
  for (const { child, parent } of edges) if (child !== parent && deps.has(child) && deps.has(parent)) deps.get(child).add(parent);
  const out = [];
  const done = new Set();
  let progress = true;
  while (out.length < tables.length && progress) {
    progress = false;
    for (const t of tables) {
      if (done.has(t) || [...deps.get(t)].some((p) => !done.has(p))) continue;
      out.push(t);
      done.add(t);
      progress = true;
    }
  }
  for (const t of tables) if (!done.has(t)) out.push(t); // FK cycles: deferred constraints cover these
  return out;
}

async function dump() {
  const client = new pg.Client({ connectionString: url, ssl, types: asText, application_name: "vpapp-backup" });
  await client.connect();
  const gzip = createGzip({ level: 9 });
  const out = createWriteStream(file, { mode: 0o600 });
  gzip.pipe(out);
  const finished = once(out, "finish");
  let failed = null;
  gzip.on("error", (e) => (failed ??= e));
  out.on("error", (e) => (failed ??= e));
  const write = async (line) => {
    if (failed) throw failed;
    if (!gzip.write(line + "\n")) await once(gzip, "drain");
  };

  const rows = {};
  let total = 0;
  try {
    await client.query("SET TIME ZONE 'UTC'");
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");

    const tables = (await client.query(
      `SELECT c.relname AS t FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = current_schema() AND c.relkind IN ('r','p') AND NOT c.relispartition ORDER BY c.relname`,
    )).rows.map((r) => r.t);
    if (!tables.length) throw new Error(`No tables in the current schema of ${db}: nothing to back up`);
    const edges = (await client.query(
      `SELECT cc.relname AS child, pc.relname AS parent FROM pg_constraint k
         JOIN pg_class cc ON cc.oid = k.conrelid JOIN pg_class pc ON pc.oid = k.confrelid
         JOIN pg_namespace n ON n.oid = cc.relnamespace
        WHERE k.contype = 'f' AND n.nspname = current_schema()`,
    )).rows;
    const cols = (await client.query(
      `SELECT c.relname AS t, a.attname AS col, a.attidentity AS ident
         FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = current_schema() AND c.relkind IN ('r','p') AND a.attnum > 0 AND NOT a.attisdropped
          AND a.attgenerated = '' ORDER BY c.relname, a.attnum`,
    )).rows;
    // Read each sequence itself: pg_sequences.last_value is NULL whenever is_called is false (e.g. right after
    // setval(seq, n, false)), which would otherwise be written as a reset to 1.
    const seqs = [];
    for (const { s } of (await client.query(
      "SELECT sequencename AS s FROM pg_sequences WHERE schemaname = current_schema() ORDER BY sequencename",
    )).rows) {
      const st = (await client.query(`SELECT last_value::text AS v, is_called FROM ${ident(s)}`)).rows[0];
      seqs.push({ s, v: st.v, called: st.is_called === true || st.is_called === "t" || st.is_called === "true" });
    }
    const hasMigrations = tables.includes("schema_migrations");
    const migrations = hasMigrations
      ? (await client.query("SELECT filename, checksum FROM schema_migrations ORDER BY filename")).rows
      : [];
    const version = (await client.query("SHOW server_version")).rows[0].server_version;

    // schema_migrations first (it has no FKs); the rest parents-first
    const order = [...(hasMigrations ? ["schema_migrations"] : []), ...fkOrder(tables.filter((t) => t !== "schema_migrations"), edges)];
    const data = order.filter((t) => t !== "schema_migrations");

    await write(`-- ${FORMAT} v${VERSION}`);
    await write(`-- ${JSON.stringify({ format: FORMAT, version: VERSION, database: db, createdAt: new Date().toISOString(), server: `PostgreSQL ${version}`, tables: order, migrations })}`);
    await write("SET client_encoding = 'UTF8';");
    await write("SET standard_conforming_strings = on;");
    await write("SET TIME ZONE 'UTC';");
    await write("BEGIN;");
    await write("SET CONSTRAINTS ALL DEFERRED;");
    for (const t of data) await write(`ALTER TABLE ${ident(t)} DISABLE TRIGGER USER;`);

    for (const t of order) {
      const tc = cols.filter((c) => c.t === t);
      const colList = tc.map((c) => ident(c.col)).join(", ");
      const override = tc.some((c) => c.ident) ? " OVERRIDING SYSTEM VALUE" : "";
      const tail = t === "schema_migrations" ? " ON CONFLICT DO NOTHING" : "";
      const head = `INSERT INTO ${ident(t)} (${colList})${override} VALUES `;
      let n = 0;
      let buf = [];
      let bytes = 0;
      const flush = async () => {
        if (!buf.length) return;
        await write(head + buf.join(",") + tail + ";");
        buf = [];
        bytes = 0;
      };
      await client.query(`DECLARE vp_backup_cur NO SCROLL CURSOR FOR SELECT ${colList} FROM ${ident(t)}`);
      for (;;) {
        const res = await client.query({ text: `FETCH ${FETCH_ROWS} FROM vp_backup_cur`, rowMode: "array" });
        if (!res.rows.length) break;
        for (const r of res.rows) {
          const tuple = `(${r.map(lit).join(",")})`;
          buf.push(tuple);
          bytes += tuple.length;
          n++;
          if (buf.length >= LINE_ROWS || bytes >= LINE_BYTES) await flush();
        }
      }
      await flush();
      await client.query("CLOSE vp_backup_cur");
      rows[t] = n;
      total += n;
    }

    // Sequences exactly as they were (identity columns and any other sequence in the schema).
    for (const s of seqs) {
      await write(`SELECT pg_catalog.setval(${lit(ident(s.s))}, ${s.v}, ${s.called ? "true" : "false"});`);
    }
    await write("SET CONSTRAINTS ALL IMMEDIATE;"); // run the deferred FK checks before the end
    for (const t of data) await write(`ALTER TABLE ${ident(t)} ENABLE TRIGGER USER;`);
    // The end marker proves the file is complete; restore-db.mjs checks these counts before it commits.
    await write(`-- ${FORMAT}-end ${JSON.stringify({ rows, total })}`);
    await write("COMMIT;");
    await client.query("COMMIT");
  } finally {
    await client.end().catch(() => {});
    gzip.end();
    await finished.catch((e) => (failed ??= e));
  }
  if (failed) throw failed;
  try {
    chmodSync(file, 0o600);
  } catch {}
  return { tables: Object.keys(rows).length, total };
}

// Only run when executed directly (restore-db.mjs and tests import lit/ident).
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let result;
  try {
    result = await dump();
  } catch (e) {
    // Never keep (or rotate in favour of) a broken dump.
    try {
      unlinkSync(file);
    } catch {}
    throw e;
  }
  const backups = readdirSync(dir).filter((f) => f.startsWith(`${db}-`) && f.endsWith(".sql.gz")).sort();
  if (Number.isFinite(keep)) for (const old of backups.slice(0, Math.max(0, backups.length - keep))) unlinkSync(path.join(dir, old));
  console.log(`Backup written: ${file} — ${result.total} rows from ${result.tables} tables (${Number.isFinite(keep) ? `keeping ${Math.min(backups.length, keep)} newest` : `${backups.length} kept; set BACKUP_KEEP to rotate`})`);
}
