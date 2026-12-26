/**
 * Due-diligence stage 2 import: data/projects-extract/json/*.json → file_extractions / extracted_fields (engine
 * 'claude-session'), then the verifier overlays in data/projects-extract/verification (engine 'claude-verifier').
 * Idempotent (same payload = no-op). Run dd:scan first so the files exist in source_files.
 *   npm run dd:import [-- --no-verification]
 */
import { readdirSync } from "node:fs";
import path from "node:path";
import { importSessionJsons, importVerification } from "../src/lib/dd/import";
import { extractDir } from "../src/lib/dd/paths";
import { progressReporter } from "../src/lib/dd/progress";
import { flag, run } from "./dd-args";

run(async () => {
  const total = readdirSync(path.join(extractDir(), "json")).filter((f) => f.endsWith(".json")).length;
  const p = progressReporter("import", total);
  const sum = await importSessionJsons({ onFile: (f) => p.tick(f) });
  p.done(sum);
  if (sum.unmatched.length) console.log(`[dd:import] unmatched JSON (run dd:scan first?): ${sum.unmatched.join(", ")}`);
  if (sum.errors.length) {
    console.error(`[dd:import] errors:\n  ${sum.errors.join("\n  ")}`);
    process.exitCode = 1;
  }
  if (!flag("no-verification")) console.log(`[dd:import] verification overlay ${JSON.stringify(await importVerification())}`);
});
