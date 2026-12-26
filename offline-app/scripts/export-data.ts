/**
 * Offline data export for the TEAM app (owner decision 2026-12-03: team only, all project data, no CRM).
 * READ-ONLY: uses the web app's own loaders (apps/web/src/lib/projects getProject) and SELECTs; writes nothing to
 * the database and changes nothing in apps/web.
 *
 * Output (offline-app/public/data):
 *   meta.json          snapshot date, counts, districts / statuses / types for the filters, and changeCursor (the
 *                      sync change-feed position of this snapshot; the app pulls GET /api/offline/changes from it)
 *   index.json         one compact row per project (all 22k): list, search, filters and map pins
 *   details/NNN.json   full project detail, bucketed by id % 256 (loaded when a project is opened)
 * and copies every image the details reference into offline-app/public/media/<storage key>.
 *
 * Run from offline-app:  npm run data
 */
import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pool, query } from "../../apps/web/src/lib/db";
import { getProject, type ProjectDetail } from "../../apps/web/src/lib/projects";
// Sync helpers (docs/OFFLINE_SYNC_API.md): the staff block, the compact index row (incl. "ap") and the change cursor.
import { currentChangeCursor, offlineIndexRow, offlineStaffBlock, type StaffBlock } from "../../apps/web/src/lib/offline/bundle";

const ROOT = path.resolve(process.cwd(), "../../offline-app/public");
const DATA = path.join(ROOT, "data");
const MEDIA = path.join(ROOT, "media");
const UPLOADS = path.resolve(process.cwd(), "public/uploads");
const BUCKETS = 256;

/** "/uploads/assets/…" (the web app's public path) → local media path inside the offline app, copying the file. */
function localMedia(url: string | null | undefined, copied: Set<string>): string | null {
  if (!url) return null;
  const m = /^\/uploads\/(.+)$/.exec(url.split("?")[0]);
  if (!m) return null; // only self-served files are bundled; external URLs are dropped (offline)
  const rel = m[1];
  const src = path.join(UPLOADS, rel);
  if (!existsSync(src)) return null;
  if (!copied.has(rel)) {
    const dst = path.join(MEDIA, rel);
    mkdirSync(path.dirname(dst), { recursive: true });
    copyFileSync(src, dst);
    copied.add(rel);
  }
  return `media/${rel}`;
}

async function main() {
  const started = Date.now();
  rmSync(DATA, { recursive: true, force: true });
  rmSync(MEDIA, { recursive: true, force: true });
  mkdirSync(path.join(DATA, "details"), { recursive: true });
  mkdirSync(MEDIA, { recursive: true });

  // Read the cursor BEFORE exporting: anything that changes during the export is pulled again by the app (safe side).
  const changeCursor = await currentChangeCursor();

  const rows = await query<{ slug: string }>("SELECT slug FROM projects WHERE is_published = 1 ORDER BY id");
  console.log(`${rows.length} projects`);
  const copied = new Set<string>();
  const index: unknown[] = [];
  const buckets: Record<string, unknown>[] = Array.from({ length: BUCKETS }, () => ({}));
  let i = 0, failed = 0;

  async function one(slug: string) {
    let p: ProjectDetail | null = null;
    for (let attempt = 1; attempt <= 3 && !p; attempt++) {
      try {
        p = await getProject(slug);
      } catch (e) {
        if (attempt === 3) { failed++; console.error(`failed ${slug}: ${(e as Error).message}`); return; }
      }
    }
    if (!p) return;
    const media = p.media
      .map((m) => ({ ...m, url: localMedia(m.url, copied) }))
      .filter((m) => m.url);
    const cover = media.find((m) => m.kind === "image")?.url ?? null;
    const logo = localMedia(p.badge.logo, copied);
    // Staff block (possession, structured configurations with asking/sellable prices, site contacts, media).
    // Staff media: bundle self-served files; keep the server path ("/uploads/…", loaded online) when not on disk.
    const s = await offlineStaffBlock(p.id);
    const staff: StaffBlock = {
      ...s,
      media: s.media.map((m) => ({ ...m, url: localMedia(m.url, copied) ?? m.url, posterUrl: localMedia(m.posterUrl, copied) ?? m.posterUrl })),
    };
    // Index row with the bundled cover/logo paths (the list works without network).
    index.push(offlineIndexRow(p, staff, cover, logo));
    buckets[p.id % BUCKETS][p.id] = {
      ...p,
      badge: { ini: p.badge.ini, logo },
      media,
      staff,
    };
    if (++i % 1000 === 0) console.log(`${i} exported · ${copied.size} files · ${Math.round((Date.now() - started) / 1000)} s`);
  }

  const queue = rows.map((r) => r.slug);
  await Promise.all(Array.from({ length: 6 }, async () => { while (queue.length) await one(queue.shift()!); }));

  (index as { id: number }[]).sort((a, b) => a.id - b.id);
  writeFileSync(path.join(DATA, "index.json"), JSON.stringify(index));
  buckets.forEach((b, k) => writeFileSync(path.join(DATA, "details", `${String(k).padStart(3, "0")}.json`), JSON.stringify(b)));

  const [snap] = await query<{ d: string | null }>("SELECT DATE_FORMAT(MAX(snapshot_as_of), '%Y-%m-%d') d FROM rera_registrations").catch(() => [{ d: null }]);
  const count = (k: string) => {
    const m = new Map<string, number>();
    for (const r of index as Record<string, string | null>[]) if (r[k]) m.set(r[k]!, (m.get(r[k]!) ?? 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1]).map(([value, n]) => ({ value, n }));
  };
  writeFileSync(path.join(DATA, "meta.json"), JSON.stringify({
    exportedAt: new Date().toISOString(),
    snapshot: snap?.d ?? null,
    projects: index.length,
    located: (index as { lat: number | null }[]).filter((r) => r.lat != null).length,
    files: copied.size,
    changeCursor,
    districts: count("di"), statuses: count("st"), types: count("t"),
    audience: "Vantique Properties team only. Contains full project data; do not share outside the team.",
  }));
  console.log(`done: ${index.length} projects, ${failed} failed, ${copied.size} media files, ${Math.round((Date.now() - started) / 1000)} s`);
  if (failed) process.exitCode = 1;
}

main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => pool().end());
