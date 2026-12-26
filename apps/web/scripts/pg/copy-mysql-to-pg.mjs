#!/usr/bin/env node
/**
 * Copy all rows from the MySQL/MariaDB database into a PostgreSQL database that already has
 * the schema (npm run db:migrate). One transaction: it all lands, or nothing does.
 *
 *   node scripts/pg/copy-mysql-to-pg.mjs <mysql-url> <postgres-url>            copy directly
 *   node scripts/pg/copy-mysql-to-pg.mjs <mysql-url> --out data.sql            write a SQL file instead
 *       (apply it later with: node scripts/pg/apply-sql-file.mjs <postgres-url> data.sql)
 *
 * Reads only the named MySQL database. Target tables must be empty (use --truncate to clear them).
 * Geometry is converted to GeoJSON + lat/lng/bbox columns, matching 001_baseline.sql.
 */
import mysql from "mysql2/promise";
import pg from "pg";
import fs from "node:fs";

const [srcUrl, dst, outFile] = process.argv.slice(2).filter((a) => !a.startsWith("--truncate"));
const truncate = process.argv.includes("--truncate");
if (!srcUrl || !dst) {
  console.error("usage: copy-mysql-to-pg.mjs <mysql-url> (<postgres-url> | --out file.sql) [--truncate]");
  process.exit(1);
}
const toFile = dst === "--out";
if (toFile && !outFile) throw new Error("--out needs a file name");

const schema = new URL(srcUrl).pathname.slice(1);
const my = await mysql.createConnection({ uri: srcUrl, dateStrings: true, supportBigNumbers: true, bigNumberStrings: true, timezone: "Z" });
await my.query("SET time_zone = '+00:00'");

// Target column lists come from the PostgreSQL schema (for file mode: from a schema-only target URL is not
// available, so we derive them from MySQL with the same geometry rules).
const myCols = (await my.query(
  `SELECT table_name t, column_name c, data_type dt, extra FROM information_schema.columns
    WHERE table_schema = ? AND table_name <> 'schema_migrations' ORDER BY table_name, ordinal_position`, [schema]))[0];
const tables = [...new Set(myCols.map((r) => r.t))];

const GEO_COLS = { "geo_boundaries.boundary": "poly", "infra_features.geom": "any", "project_locations.geom": "point" };

function bbox(geo) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const walk = (c) => {
    if (typeof c[0] === "number") {
      minX = Math.min(minX, c[0]); maxX = Math.max(maxX, c[0]);
      minY = Math.min(minY, c[1]); maxY = Math.max(maxY, c[1]);
    } else c.forEach(walk);
  };
  if (geo.type === "GeometryCollection") geo.geometries.forEach((g) => walk(g.coordinates));
  else walk(geo.coordinates);
  return [minX, minY, maxX, maxY];
}

const lit = (v) => {
  if (v === null || v === undefined) return "NULL";
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : "NULL";
  if (Buffer.isBuffer(v)) return `'\\x${v.toString("hex")}'::bytea`;
  return `'${String(v).replace(/'/g, "''")}'`;
};

let pgc = null;
let fd = null;
if (toFile) {
  fd = fs.openSync(outFile, "w");
  fs.writeSync(fd, "-- VPapp data export (MySQL → PostgreSQL). Apply with scripts/pg/apply-sql-file.mjs\n");
} else {
  const ssl = process.env.DATABASE_SSL === "require" ? { rejectUnauthorized: false } : process.env.DATABASE_SSL === "verify" ? true : undefined;
  pgc = new pg.Client({ connectionString: dst, ssl });
  await pgc.connect();
  await pgc.query("SET TIME ZONE 'UTC'");
}
const write = async (sql, params) => {
  if (toFile) fs.writeSync(fd, sql + ";\n");
  else await pgc.query(sql, params);
};

const BEGIN = ["BEGIN", "SET CONSTRAINTS ALL DEFERRED"];
for (const s of BEGIN) await write(s);
for (const t of tables) await write(`ALTER TABLE "${t}" DISABLE TRIGGER USER`);
if (truncate) await write(`TRUNCATE ${tables.map((t) => `"${t}"`).join(", ")} RESTART IDENTITY CASCADE`);

let total = 0;
for (const t of tables) {
  const tc = myCols.filter((c) => c.t === t && !/GENERATED/i.test(c.extra));
  const sel = tc.map((c) => {
    const g = GEO_COLS[`${t}.${c.c}`];
    if (g) return `ST_AsGeoJSON(\`${c.c}\`, 7) AS \`${c.c}\``;
    return `\`${c.c}\``;
  }).join(", ");
  const pk = (await my.query(
    "SELECT column_name c FROM information_schema.statistics WHERE table_schema = ? AND table_name = ? AND index_name = 'PRIMARY' ORDER BY seq_in_index",
    [schema, t]))[0].map((r) => `\`${r.c}\``);
  const order = pk.length ? `ORDER BY ${pk.join(", ")}` : "";

  // target columns
  const targetCols = [];
  for (const c of tc) {
    const g = GEO_COLS[`${t}.${c.c}`];
    if (g === "point") targetCols.push("lng", "lat");
    else if (g === "poly") targetCols.push(c.c, "min_lng", "min_lat", "max_lng", "max_lat");
    else if (g === "any") targetCols.push(c.c, "gtype", "lng", "lat", "min_lng", "min_lat", "max_lng", "max_lat");
    else targetCols.push(c.c);
  }
  const batch = Math.max(1, Math.min(500, Math.floor(60000 / targetCols.length)));
  let offset = 0;
  let n = 0;
  for (;;) {
    const [rows] = await my.query(`SELECT ${sel} FROM \`${t}\` ${order} LIMIT ? OFFSET ?`, [batch, offset]);
    if (!rows.length) break;
    offset += rows.length;
    const values = [];
    for (const r of rows) {
      const v = [];
      for (const c of tc) {
        const g = GEO_COLS[`${t}.${c.c}`];
        let x = r[c.c];
        if (g) {
          const geo = JSON.parse(x);
          if (g === "point") { v.push(geo.coordinates[0], geo.coordinates[1]); continue; }
          const [a, b, cc, d] = bbox(geo);
          if (g === "poly") { v.push(JSON.stringify(geo), a, b, cc, d); continue; }
          const gtype = geo.type.toUpperCase();
          const isPt = geo.type === "Point";
          v.push(JSON.stringify(geo), gtype, isPt ? geo.coordinates[0] : null, isPt ? geo.coordinates[1] : null, a, b, cc, d);
          continue;
        }
        if (typeof x === "string" && /^0000-00-00/.test(x)) x = null;
        v.push(x);
      }
      values.push(v);
    }
    const colList = targetCols.map((c) => `"${c}"`).join(", ");
    if (toFile) {
      await write(`INSERT INTO "${t}" (${colList}) VALUES\n${values.map((v) => `(${v.map(lit).join(",")})`).join(",\n")}`);
    } else {
      let i = 0;
      const ph = values.map((v) => `(${v.map(() => `$${++i}`).join(",")})`).join(",");
      await write(`INSERT INTO "${t}" (${colList}) VALUES ${ph}`, values.flat());
    }
    n += rows.length;
  }
  total += n;
  if (n) process.stderr.write(`${t}: ${n}\n`);
}

// identity sequences follow the copied ids
const idCols = myCols.filter((c) => /auto_increment/i.test(c.extra));
for (const c of idCols) {
  await write(
    `SELECT setval(pg_get_serial_sequence('"${c.t}"', '${c.c}'), COALESCE((SELECT MAX("${c.c}") FROM "${c.t}"), 0) + 1, false)`,
  );
}
await write("SET CONSTRAINTS ALL IMMEDIATE"); // run the deferred FK checks now
for (const t of tables) await write(`ALTER TABLE "${t}" ENABLE TRIGGER USER`);
await write("COMMIT");

await my.end();
if (pgc) await pgc.end();
if (fd) fs.closeSync(fd);
console.error(`copied ${total} rows from ${tables.length} tables${toFile ? ` → ${outFile}` : ""}`);
