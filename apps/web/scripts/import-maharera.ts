/**
 * CLI for the AskRera MahaRERA CSV import.
 *
 *   npm run import:maharera -- <path/to/file.csv>              dry run: stage + diff report, no live changes
 *   npm run import:maharera -- <path/to/file.csv> --publish    stage and then publish in one go
 *   npm run import:maharera -- --publish-id <importId>         publish a previously staged import
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { pool } from "../src/lib/db";
import { publishImport, stageImport } from "../src/lib/importer/run";

async function main() {
  const args = process.argv.slice(2);
  const idIdx = args.indexOf("--publish-id");
  if (idIdx >= 0) {
    const id = Number(args[idIdx + 1]);
    if (!Number.isInteger(id)) throw new Error("--publish-id needs a numeric import id");
    console.log(JSON.stringify(await publishImport(id, null), null, 2));
    return;
  }
  const file = args.find((a) => !a.startsWith("--"));
  if (!file) throw new Error("Usage: npm run import:maharera -- <file.csv> [--publish]");
  const abs = path.resolve(file);
  const { importId, stats } = await stageImport(readFileSync(abs), path.basename(abs), null);
  console.log(`Staged import #${importId}`);
  console.log(JSON.stringify(stats, null, 2));
  if (stats.previouslyPublishedSameFile) console.warn("! This exact file has already been published once.");
  if (args.includes("--publish")) {
    const t = Date.now();
    const res = await publishImport(importId, null);
    console.log(`Published import #${importId} in ${((Date.now() - t) / 1000).toFixed(1)}s`);
    console.log(JSON.stringify(res, null, 2));
  } else {
    console.log(`Dry run only. To apply: npm run import:maharera -- --publish-id ${importId}`);
  }
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => pool().end());
