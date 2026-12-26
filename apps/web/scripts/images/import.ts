/**
 * Project images from trusted sources (docs/IMAGE_SOURCES.md). DRY RUN BY DEFAULT: discovers candidates and prints
 * per-source hit rates; writes nothing to the database and downloads no image bytes.
 *
 *   npx tsx --conditions=react-server --env-file=.env.local scripts/images/import.ts                    dry run, 20 projects
 *   … scripts/images/import.ts --limit 50 --source developer_site,wikimedia_commons                    choose sources
 *   … scripts/images/import.ts --project 3467,12006 --max-per-project 6                                specific projects
 *   … scripts/images/import.ts --json ../../data/raw/media-sources/pilot.json                           save the report
 *   … scripts/images/import.ts --apply --limit 20                                                        WRITE (needs migration 037)
 *
 * Sources: developer_site, developer_youtube, brochure_pdf, wikimedia_commons, openverse, mapillary (default: all).
 * --apply: developer-website images are stored official_builder and published with the owner's attestation
 * (2026-11-17); every other source is queued for review in Admin → Media sources (/admin/media-sources).
 * robots.txt is honoured for every host; listing portals and Google are never requested.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pool } from "../../src/lib/db";
import { runMediaSources } from "../../src/lib/media-sources/run";
import { MEDIA_SOURCES, type MediaSource } from "../../src/lib/media-sources/types";

function arg(name: string): string | null {
  const i = process.argv.indexOf(name);
  if (i >= 0) return process.argv[i + 1] ?? null;
  const eq = process.argv.find((a) => a.startsWith(`${name}=`));
  return eq ? eq.slice(name.length + 1) : null;
}

export function parseArgs() {
  const apply = process.argv.includes("--apply");
  const limit = Math.max(1, Math.min(5000, Number(arg("--limit") ?? 20) || 20));
  const maxPerProject = Math.max(1, Math.min(30, Number(arg("--max-per-project") ?? 8) || 8));
  const projectIds = (arg("--project") ?? "").split(",").map((s) => Number(s.trim())).filter((n) => Number.isInteger(n) && n > 0);
  const rawSources = (arg("--source") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const bad = rawSources.filter((s) => !(MEDIA_SOURCES as readonly string[]).includes(s));
  if (bad.length) throw new Error(`Unknown --source ${bad.join(", ")}. Use: ${MEDIA_SOURCES.join(", ")}`);
  return { apply, limit, maxPerProject, projectIds, sources: rawSources as MediaSource[], json: arg("--json") };
}

async function main() {
  const a = parseArgs();
  const db = new URL(process.env.DATABASE_URL ?? "postgres://localhost/").pathname.slice(1);
  console.log(`${a.apply ? "APPLY" : "DRY RUN (nothing written)"} on database "${db}" · sources: ${(a.sources.length ? a.sources : MEDIA_SOURCES).join(", ")}`);
  const r = await runMediaSources({ ...a, log: (m) => console.log(m) });
  console.log("\nPer source (projects checked / applicable / with candidates / with NEW candidates · candidates new/total · refused):");
  for (const [s, v] of Object.entries(r.perSource)) {
    console.log(`  ${s.padEnd(18)} ${v.projectsChecked} / ${v.applicable} / ${v.withCandidates} / ${v.withNewCandidates} · ${v.newCandidates}/${v.candidates} · ${v.refused}`);
  }
  console.log(`Requests: ${r.requests}${r.runId ? ` · run #${r.runId}` : ""}`);
  if (a.json) {
    const out = path.resolve(a.json);
    mkdirSync(path.dirname(out), { recursive: true });
    writeFileSync(out, JSON.stringify(r, null, 2));
    console.log(`Report written to ${out}`);
  }
}

if (process.argv[1] && /import\.ts$/.test(process.argv[1])) {
  main()
    .catch((e) => {
      console.error(e instanceof Error ? e.message : e);
      process.exitCode = 1;
    })
    .finally(() => pool().end());
}
