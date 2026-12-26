/**
 * Import photos, floor plans, videos, PDFs and YouTube links from cached Mumbai Property Exchange project pages
 * (run `npm run market:collect -- --source mpe ...` first). Owner permission 2026-12-17; see src/lib/market/mpe-media.ts.
 *
 *   npm run mpe:media -- --dry-run                   (count what would be fetched)
 *   npm run mpe:media -- --max-files 300 --delay-s 10
 *   npm run mpe:media -- --kinds image,floor_plan    (photos and plans only)
 */
import { pool } from "../src/lib/db";
import { runMpeMedia, type MediaRunOptions } from "../src/lib/market/mpe-media";

const arg = (n: string) => {
  const i = process.argv.indexOf(n);
  return i >= 0 ? (process.argv[i + 1] ?? null) : null;
};

async function main() {
  const kinds = arg("--kinds")?.split(",").map((s) => s.trim()) as MediaRunOptions["kinds"] | undefined;
  const started = Date.now();
  const r = await runMpeMedia({
    maxFiles: Math.max(1, Number(arg("--max-files") ?? 200)),
    minDelayMs: Math.max(5, Number(arg("--delay-s") ?? 10)) * 1000,
    kinds, dryRun: process.argv.includes("--dry-run"), log: (l) => console.log(l),
  });
  console.log(`\n# MPE media${process.argv.includes("--dry-run") ? " (dry run)" : ""}: ${Math.round((Date.now() - started) / 1000)} s`);
  console.log(`  pages ${r.pages}, matched ${r.matched}; files queued ${r.queued}, fetched ${r.fetched} (${Math.round(r.bytes / 1048576)} MB), stored ${r.stored}, already held ${r.linkedExisting}`);
  console.log(`  YouTube links ${r.youtube}; failed ${r.failed}; robots-blocked ${r.skippedRobots}; stopped by ${r.stoppedBy}`);
  if (r.stoppedBy === "refused") process.exitCode = 2;
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => pool().end());
