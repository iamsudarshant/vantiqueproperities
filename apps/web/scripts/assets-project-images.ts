/**
 * Project images (Agent G) from official developer pages that were matched to a project and APPROVED in
 * Admin → Enrichment (fact_candidates.status = 'approved', site still approved). Stores official_builder images,
 * NOT displayed until an editor approves them in Admin → Assets.
 *
 *   npm run assets:project-images                       every approved page
 *   npm run assets:project-images -- --site 3           one site
 *   npm run assets:project-images -- --project 120      one project
 *   npm run assets:project-images -- --per-page 8       at most 8 image downloads per page (default 12)
 *
 * Skips people / stock / icon images by keyword, images < 300 px, SVG/GIF graphics; de-duplicates by perceptual
 * hash against everything already linked to the project (MahaRERA plans included); one primary elevation per project.
 */
import { listApprovedPages, runProjectImages } from "../src/lib/assets/run-images";
import { pool } from "../src/lib/db";

function arg(name: string): string | null {
  const i = process.argv.indexOf(name);
  return i >= 0 ? (process.argv[i + 1] ?? null) : null;
}

async function main() {
  const siteId = arg("--site") ? Number(arg("--site")) : null;
  const projectId = arg("--project") ? Number(arg("--project")) : null;
  const maxPerPage = Number(arg("--per-page") ?? 12);
  const pages = await listApprovedPages({ siteId, projectId });
  if (!pages.length) {
    console.log("No approved project pages: approve official sites and their matched facts in Admin → Enrichment first. Nothing fetched.");
    return;
  }
  console.log(`${pages.length} approved page(s) across ${new Set(pages.map((p) => p.projectId)).size} project(s).`);
  const s = await runProjectImages({ siteId, projectId, actorId: null, maxPerPage });
  console.log(`Pages fetched ${s.pagesFetched}/${s.pages} · projects ${s.projects} · stored ${s.stored} · duplicates ${s.duplicates} · primary set ${s.primarySet} · requests ${s.requests}`);
  const skipped = Object.entries(s.skipped);
  console.log(skipped.length ? `Skipped: ${skipped.map(([k, n]) => `${k} ${n}`).join(", ")}` : "Skipped: none");
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => pool().end());
