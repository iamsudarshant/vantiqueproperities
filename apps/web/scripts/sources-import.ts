/**
 * CSV import CLI for the manual / licensed sources (Agents E, F, H). Dry run by default; --commit writes.
 *
 *   npm run sources:import -- --kind=litigation     --file=cases.csv            [--commit]
 *   npm run sources:import -- --kind=listings       --file=feed.csv --licence=AGR-2026-01 [--commit]
 *   npm run sources:import -- --kind=ready-reckoner --file=asr-2025.csv          [--commit]
 *
 * Nothing here fetches eCourts, the High Court, NCLT/IBBI, consumer commissions, listing portals or IGR: those sources
 * are CAPTCHA-gated, manual-only or excluded by their terms. Files must come from a person or a licensed provider.
 */
import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { pool } from "../src/lib/db";
import { MAX_IMPORT_BYTES } from "../src/lib/sources/csv";
import { importLitigationCsv } from "../src/lib/sources/litigation";
import { importListingFeed } from "../src/lib/sources/market";
import { importReadyReckonerCsv } from "../src/lib/sources/ready-reckoner";

const arg = (name: string) => process.argv.find((x) => x.startsWith(`--${name}=`))?.slice(name.length + 3);

async function main() {
  const kind = arg("kind");
  const file = arg("file");
  const commit = process.argv.includes("--commit");
  if (!kind || !file) throw new Error("Usage: --kind=litigation|listings|ready-reckoner --file=path.csv [--licence=REF] [--commit]");
  const abs = path.resolve(file);
  if (statSync(abs).size > MAX_IMPORT_BYTES) throw new Error(`File is larger than ${MAX_IMPORT_BYTES / 1024 / 1024} MB.`);
  const text = readFileSync(abs, "utf8");
  const common = { dryRun: !commit, actorId: null, fileName: path.basename(abs) };
  let result: unknown;
  if (kind === "litigation") {
    const r = await importLitigationCsv(text, common);
    result = { ...r, preview: r.preview.slice(0, 20) };
  } else if (kind === "listings") {
    result = await importListingFeed(text, { ...common, licenceRef: arg("licence") ?? "" });
  } else if (kind === "ready-reckoner") {
    result = await importReadyReckonerCsv(text, common);
  } else throw new Error(`Unknown --kind=${kind}`);
  console.log(JSON.stringify(result, null, 2));
  console.log(commit ? "Committed." : "Dry run: nothing written. Re-run with --commit to import.");
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => pool().end());
