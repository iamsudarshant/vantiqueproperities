#!/usr/bin/env node
/**
 * Local PostgreSQL for development and tests, without Docker.
 *
 *   npm run db:local            start (foreground; Ctrl+C stops it)
 *   npm run db:local -- --init  first run only: create the cluster
 *
 * Data lives in apps/web/var/pgdata (git-ignored). Defaults: port 5433, user "vpapp",
 * password "vpapp_local". Override with PG_LOCAL_PORT / PG_LOCAL_PASSWORD.
 * Matching DATABASE_URL: postgres://vpapp:vpapp_local@127.0.0.1:5433/vpapp
 */
import EmbeddedPostgres from "embedded-postgres";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.resolve(here, "..", "var", "pgdata");
const port = Number(process.env.PG_LOCAL_PORT || 5433);
const password = process.env.PG_LOCAL_PASSWORD || "vpapp_local";
const dbs = (process.env.PG_LOCAL_DBS || "vpapp,vpapp_test").split(",");

const pg = new EmbeddedPostgres({
  databaseDir: dataDir,
  user: "vpapp",
  password,
  port,
  persistent: true,
  initdbFlags: ["--encoding=UTF8", "--locale=C"],
  onLog: () => {},
});

const fresh = !fs.existsSync(path.join(dataDir, "PG_VERSION"));
if (fresh || process.argv.includes("--init")) {
  if (!fresh) {
    console.error(`Cluster already exists at ${dataDir}; refusing to re-init.`);
    process.exit(1);
  }
  await pg.initialise();
}
await pg.start();
for (const db of dbs) {
  try {
    await pg.createDatabase(db);
    console.log(`created database ${db}`);
  } catch {
    /* exists */
  }
}
console.log(`PostgreSQL running on 127.0.0.1:${port} (data: ${dataDir})`);
console.log(`DATABASE_URL=postgres://vpapp:${password}@127.0.0.1:${port}/vpapp`);

const stop = async () => {
  await pg.stop();
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
setInterval(() => {}, 1 << 30);
