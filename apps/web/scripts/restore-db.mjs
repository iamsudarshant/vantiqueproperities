// Restore a backup written by scripts/backup-db.mjs into a PostgreSQL database that already has the schema.
//
//   npm run db:migrate                                      (target must be migrated first)
//   npm run db:restore -- backups/<db>-<stamp>.sql.gz --yes                 target must hold no data
//   npm run db:restore -- backups/<db>-<stamp>.sql.gz --yes --truncate      replace the target's data
//   DATABASE_URL=postgres://… node scripts/restore-db.mjs <file> --yes       (any target; --url=<postgres-url> also works)
//
// Everything runs in ONE transaction: FKs deferred, user triggers disabled, rows inserted, sequences reset, FK checks
// run, per-table row counts compared with the backup's end marker — then COMMIT. Any error or mismatch rolls it all back.
// Refuses unless --yes is given, and unless the target has no rows or --truncate is given. "No rows" ignores
// schema_migrations and the reference rows that db/migrations itself seeds (e.g. 002_reference_data.sql), so a freshly
// migrated database counts as empty; those seeded tables are cleared before the backup's rows go in.
// The target must have every migration the backup was taken at (run npm run db:migrate on it first).
import { createReadStream, existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { createGunzip } from "node:zlib";
import { fileURLToPath } from "node:url";
import pg from "pg";

const FORMAT = "vpapp-backup";
const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const urlArg = args.find((a) => a.startsWith("--url="))?.slice(6);
const file = args.find((a) => !a.startsWith("--"));

function fail(msg) {
  console.error(msg);
  process.exit(1);
}

if (!file) fail("usage: restore-db.mjs <backup.sql.gz> --yes [--truncate] [--url=postgres://…]");
if (!existsSync(file)) fail(`No such file: ${file}`);
const url = urlArg ?? process.env.DATABASE_URL;
if (!url) fail("DATABASE_URL is not set (or pass --url=postgres://…)");
if (!/^postgres(ql)?:\/\//.test(url)) fail("Target must be a postgres:// URL");
const target = new URL(url);
const where = `${decodeURIComponent(target.pathname.slice(1))} on ${target.hostname}:${target.port || 5432}`;
if (!flag("yes")) fail(`Refusing to restore without --yes. This writes ${path.basename(file)} into ${where}.`);
const truncate = flag("truncate");

const MIGRATIONS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "db", "migrations");

/** Tables that migrations seed with reference rows (INSERT INTO "x" in db/migrations/*.sql). */
function migrationSeededTables() {
  if (!existsSync(MIGRATIONS_DIR)) return new Set();
  const out = new Set();
  for (const f of readdirSync(MIGRATIONS_DIR).filter((n) => /^\d{3}_.+\.sql$/.test(n))) {
    const sql = readFileSync(path.join(MIGRATIONS_DIR, f), "utf8");
    for (const m of sql.matchAll(/^\s*INSERT\s+INTO\s+"?([A-Za-z0-9_]+)"?/gim)) out.add(m[1]);
  }
  return out;
}

const ident = (s) => `"${String(s).replace(/"/g, '""')}"`;
const ssl = process.env.DATABASE_SSL === "require" ? { rejectUnauthorized: false } : process.env.DATABASE_SSL === "verify" ? true : undefined;

function lines(f) {
  const stream = createReadStream(f);
  const input = f.endsWith(".gz") ? stream.pipe(createGunzip()) : stream;
  stream.on("error", (e) => input.destroy(e));
  return readline.createInterface({ input, crlfDelay: Infinity });
}

/** Read the two header lines: the format tag and the JSON manifest. */
async function readHeader(f) {
  const rl = lines(f);
  const head = [];
  for await (const l of rl) {
    head.push(l);
    if (head.length === 2) break;
  }
  rl.close();
  if (head[0] !== `-- ${FORMAT} v1`) {
    fail(`${path.basename(file)} is not a ${FORMAT} file (first line: ${JSON.stringify((head[0] ?? "").slice(0, 80))}).` +
      " MySQL-era mysqldump files cannot be restored into PostgreSQL; load them into MySQL and use scripts/pg/copy-mysql-to-pg.mjs.");
  }
  return JSON.parse(head[1].slice(3));
}

const manifest = await readHeader(file);
const client = new pg.Client({ connectionString: url, ssl, application_name: "vpapp-restore" });
await client.connect();
let committed = false;
try {
  await client.query("SET TIME ZONE 'UTC'");
  const tables = (await client.query(
    `SELECT c.relname AS t FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = current_schema() AND c.relkind IN ('r','p') AND NOT c.relispartition ORDER BY c.relname`,
  )).rows.map((r) => r.t);
  if (!tables.length) fail(`${where} has no tables. Run npm run db:migrate against it first.`);
  const missingTables = manifest.tables.filter((t) => !tables.includes(t));
  if (missingTables.length) fail(`Target lacks tables from the backup: ${missingTables.join(", ")}. Run npm run db:migrate first.`);

  // Schema level: every migration in the backup must be applied on the target.
  if (manifest.migrations?.length && tables.includes("schema_migrations")) {
    const applied = new Map((await client.query("SELECT filename, checksum FROM schema_migrations")).rows.map((r) => [r.filename, r.checksum]));
    const missing = manifest.migrations.filter((m) => !applied.has(m.filename));
    if (missing.length) fail(`Target is missing migrations the backup was taken at: ${missing.map((m) => m.filename).join(", ")}. Run npm run db:migrate first.`);
    const changed = manifest.migrations.filter((m) => applied.get(m.filename) !== m.checksum);
    if (changed.length) console.warn(`warning: migration checksums differ from the backup's: ${changed.map((m) => m.filename).join(", ")}`);
  }

  const dataTables = tables.filter((t) => t !== "schema_migrations");
  const nonEmpty = [];
  for (const t of dataTables) {
    const r = await client.query(`SELECT EXISTS (SELECT 1 FROM ${ident(t)}) AS x`);
    if (r.rows[0].x) nonEmpty.push(t);
  }
  const seeded = migrationSeededTables();
  const userData = nonEmpty.filter((t) => !seeded.has(t));
  if (userData.length && !truncate) {
    fail(`Refusing: ${where} already holds data in ${userData.length} table(s) (${userData.slice(0, 8).join(", ")}${userData.length > 8 ? ", …" : ""}).` +
      " Pass --truncate to replace it (take a backup of it first: npm run db:backup).");
  }

  console.log(`Restoring ${path.basename(file)} (${manifest.database}, taken ${manifest.createdAt}) into ${where}${truncate ? " — truncating existing data" : ""} …`);
  await client.query("BEGIN");
  // --truncate: replace everything. Otherwise only migration-seeded reference rows are present; the backup holds its own copy.
  const clear = truncate ? dataTables : nonEmpty;
  if (clear.length) {
    if (!truncate) console.log(`  replacing migration-seeded reference rows in: ${clear.join(", ")}`);
    await client.query(`TRUNCATE ${clear.map(ident).join(", ")} RESTART IDENTITY CASCADE`);
  }

  let end = null;
  let statements = 0;
  const t0 = Date.now();
  for await (const line of lines(file)) {
    if (!line || line === "BEGIN;") continue; // the transaction is ours
    if (line.startsWith(`-- ${FORMAT}-end `)) {
      end = JSON.parse(line.slice(`-- ${FORMAT}-end `.length));
      continue;
    }
    if (line.startsWith("--")) continue;
    if (line === "COMMIT;") break;
    if (end) throw new Error("Unexpected statement after the end marker");
    await client.query(line);
    if (++statements % 200 === 0) process.stderr.write(`  ${statements} statements …\r`);
  }
  if (!end) throw new Error("Backup file is incomplete (no end marker): nothing restored");

  // Safety net: no identity/serial sequence may hand out an id that already exists (older backups wrote
  // "setval(seq, 1, false)" for sequences whose is_called was false).
  const serials = (await client.query(
    `SELECT c.relname AS t, a.attname AS col, pg_get_serial_sequence(quote_ident(c.relname), a.attname) AS seq
       FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
      WHERE c.relnamespace = current_schema()::regnamespace AND c.relkind = 'r' AND a.attnum > 0 AND NOT a.attisdropped
        AND pg_get_serial_sequence(quote_ident(c.relname), a.attname) IS NOT NULL`,
  )).rows;
  let advanced = 0;
  for (const r of serials) {
    const max = Number((await client.query(`SELECT COALESCE(MAX(${ident(r.col)}), 0)::bigint AS m FROM ${ident(r.t)}`)).rows[0].m);
    const st = (await client.query(`SELECT last_value, is_called FROM ${r.seq}`)).rows[0];
    const next = st.is_called ? Number(st.last_value) + 1 : Number(st.last_value);
    if (max > 0 && next <= max) {
      await client.query("SELECT pg_catalog.setval($1, $2, true)", [r.seq, max]);
      advanced++;
    }
  }
  if (advanced) console.log(`  advanced ${advanced} sequence(s) past the restored ids`);

  // Verify row counts before committing.
  const bad = [];
  for (const [t, n] of Object.entries(end.rows)) {
    const got = Number((await client.query(`SELECT COUNT(*)::bigint AS n FROM ${ident(t)}`)).rows[0].n);
    if (t === "schema_migrations" ? got < n : got !== n) bad.push(`${t}: backup ${n}, restored ${got}`);
  }
  if (bad.length) throw new Error(`Row counts differ after restore — rolled back:\n  ${bad.join("\n  ")}`);
  await client.query("COMMIT");
  committed = true;
  console.log(`Restored ${end.total} rows into ${Object.keys(end.rows).length} tables (${statements} statements, ${((Date.now() - t0) / 1000).toFixed(1)} s). Row counts verified.`);
} catch (e) {
  if (!committed) await client.query("ROLLBACK").catch(() => {});
  console.error(`Restore failed, nothing changed: ${e instanceof Error ? e.message : e}`);
  process.exitCode = 1;
} finally {
  await client.end().catch(() => {});
}
