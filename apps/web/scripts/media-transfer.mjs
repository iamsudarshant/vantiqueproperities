// Move uploaded media (public/uploads) between machines through the PostgreSQL database, for servers that have no
// file access (e.g. Coolify without SSH). The files travel in a temporary table, `media_transfer`, on the same
// authenticated, encrypted connection the app uses; nothing is published anywhere.
//
//   1. On the PC that has the files (DATABASE_URL = the production database, DATABASE_SSL=require if remote):
//        node scripts/media-transfer.mjs push [dir]        default dir: public/uploads
//   2. On the server, inside the app container (Coolify → Scheduled Tasks → run once):
//        cd /app/apps/web && node scripts/media-transfer.mjs pull [dir]
//   3. When the files are in place:
//        node scripts/media-transfer.mjs drop               removes the table
//   node scripts/media-transfer.mjs status                 rows / bytes waiting in the table
//
// push skips files already in the table with the same size and SHA-256; pull skips files already on disk with the
// same size and SHA-256 and never writes outside [dir]. Paths keep the app's upload naming ([a-z0-9_.-] segments).
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync, renameSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const [cmd, dirArg] = process.argv.slice(2);
const dir = path.resolve(appRoot, dirArg ?? "public/uploads");
const url = process.env.DATABASE_URL;
if (!url || !/^postgres(ql)?:\/\//.test(url)) fail("DATABASE_URL must be a postgres:// URL");
const ssl = process.env.DATABASE_SSL === "require" ? { rejectUnauthorized: false } : process.env.DATABASE_SSL === "verify" ? true : undefined;
const SEGMENT = /^[a-z0-9_.-]+$/i;
const MAX_FILE = 200 * 1024 * 1024;

function fail(msg) {
  console.error(msg);
  process.exit(1);
}
const sha = (buf) => createHash("sha256").update(buf).digest("hex");
const mb = (n) => `${(n / 1048576).toFixed(1)} MB`;

function walk(root, rel = "") {
  const out = [];
  for (const e of readdirSync(path.join(root, rel), { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...walk(root, r));
    else if (e.isFile()) out.push(r);
  }
  return out;
}

const client = new pg.Client({ connectionString: url, ssl, application_name: "vpapp-media-transfer" });
await client.connect();
const ensureTable = () =>
  client.query(`CREATE TABLE IF NOT EXISTS media_transfer (
    path text PRIMARY KEY, size bigint NOT NULL, sha256 char(64) NOT NULL, data bytea NOT NULL,
    created_at timestamp NOT NULL DEFAULT now())`);

try {
  if (cmd === "push") {
    if (!existsSync(dir)) fail(`No such folder: ${dir}`);
    await ensureTable();
    const have = new Map((await client.query("SELECT path, size, sha256 FROM media_transfer")).rows.map((r) => [r.path, r]));
    const files = walk(dir);
    let sent = 0, skipped = 0, bytes = 0, bad = 0;
    for (const rel of files) {
      if (!rel.split("/").every((s) => SEGMENT.test(s) && s !== "." && s !== "..")) {
        console.warn(`skip (name not allowed): ${rel}`);
        bad++;
        continue;
      }
      const size = statSync(path.join(dir, rel)).size;
      if (size > MAX_FILE) {
        console.warn(`skip (over ${mb(MAX_FILE)}): ${rel}`);
        bad++;
        continue;
      }
      const buf = readFileSync(path.join(dir, rel));
      const hash = sha(buf);
      const prev = have.get(rel);
      if (prev && Number(prev.size) === size && prev.sha256 === hash) {
        skipped++;
        continue;
      }
      await client.query(
        `INSERT INTO media_transfer (path, size, sha256, data) VALUES ($1, $2, $3, $4)
         ON CONFLICT (path) DO UPDATE SET size = EXCLUDED.size, sha256 = EXCLUDED.sha256, data = EXCLUDED.data, created_at = now()`,
        [rel, size, hash, buf],
      );
      sent++;
      bytes += size;
      if (sent % 50 === 0) console.log(`  ${sent} files sent (${mb(bytes)}) …`);
    }
    console.log(`push done: ${sent} sent (${mb(bytes)}), ${skipped} unchanged, ${bad} skipped, ${files.length} files in ${dir}`);
  } else if (cmd === "pull") {
    const exists = (await client.query("SELECT to_regclass('media_transfer') AS t")).rows[0].t;
    if (!exists) fail("Nothing to pull: table media_transfer does not exist.");
    mkdirSync(dir, { recursive: true });
    const paths = (await client.query("SELECT path, size, sha256 FROM media_transfer ORDER BY path")).rows;
    let written = 0, same = 0, bad = 0, bytes = 0;
    for (const p of paths) {
      const parts = p.path.split("/");
      const target = path.join(dir, ...parts);
      if (!parts.every((s) => SEGMENT.test(s) && s !== "." && s !== "..") || !target.startsWith(dir + path.sep)) {
        console.warn(`skip (unsafe path): ${p.path}`);
        bad++;
        continue;
      }
      if (existsSync(target) && statSync(target).size === Number(p.size) && sha(readFileSync(target)) === p.sha256) {
        same++;
        continue;
      }
      const { data } = (await client.query("SELECT data FROM media_transfer WHERE path = $1", [p.path])).rows[0];
      if (sha(data) !== p.sha256) {
        console.warn(`skip (checksum mismatch): ${p.path}`);
        bad++;
        continue;
      }
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(`${target}.part`, data);
      renameSync(`${target}.part`, target);
      written++;
      bytes += data.length;
    }
    console.log(`pull done: ${written} written (${mb(bytes)}), ${same} already present, ${bad} skipped, into ${dir}`);
    if (bad) process.exitCode = 1;
  } else if (cmd === "status") {
    const exists = (await client.query("SELECT to_regclass('media_transfer') AS t")).rows[0].t;
    if (!exists) console.log("media_transfer: not present");
    else {
      const r = (await client.query("SELECT count(*)::int n, coalesce(sum(size),0)::bigint b FROM media_transfer")).rows[0];
      console.log(`media_transfer: ${r.n} files, ${mb(Number(r.b))}`);
    }
  } else if (cmd === "drop") {
    await client.query("DROP TABLE IF EXISTS media_transfer");
    console.log("media_transfer dropped");
  } else {
    fail("usage: media-transfer.mjs push|pull|status|drop [dir]");
  }
} finally {
  await client.end();
}
