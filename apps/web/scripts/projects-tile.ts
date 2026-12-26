/**
 * Stage 1 of the /projects analysis: inventory + exact-duplicate detection + full-resolution tiling.
 * Never modifies originals; writes tiles and inventory.json under data/projects-extract/.
 *   npx tsx scripts/projects-tile.ts
 */
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";

const ROOT = path.resolve(__dirname, "../../../projects");
const OUT = path.resolve(__dirname, "../../../data/projects-extract");
const TILE_H = 1100;
const OVERLAP = 120;
const IMAGE_EXT = new Set([".png", ".jpg", ".jpeg", ".webp", ".tif", ".tiff", ".bmp", ".heic"]);

async function walk(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await walk(p)));
    else out.push(p);
  }
  return out;
}

async function main() {
  const files = (await walk(ROOT)).sort();
  const seen = new Map<string, string>();
  const inventory = [];
  for (const f of files) {
    const rel = path.relative(ROOT, f).replaceAll("\\", "/");
    const buf = await readFile(f);
    const sha256 = createHash("sha256").update(buf).digest("hex");
    const st = await stat(f);
    const ext = path.extname(f).toLowerCase();
    const viewId = /project_view_(\d+)/.exec(rel)?.[1] ?? null;
    const duplicateOf = seen.get(sha256) ?? null;
    if (!duplicateOf) seen.set(sha256, rel);
    const row: Record<string, unknown> = { file: rel, ext, bytes: st.size, modified: st.mtime.toISOString(), sha256, viewId, duplicateOf, tiles: [] as string[] };
    if (IMAGE_EXT.has(ext) && !duplicateOf) {
      const meta = await sharp(buf).metadata();
      row.width = meta.width;
      row.height = meta.height;
      const slug = rel.replace(/[^a-z0-9]+/gi, "_").replace(/_png$/i, "");
      const dir = path.join(OUT, "tiles", slug);
      await mkdir(dir, { recursive: true });
      const tiles: string[] = [];
      for (let top = 0, i = 0; top < meta.height!; top += TILE_H - OVERLAP, i++) {
        const h = Math.min(TILE_H, meta.height! - top);
        const t = path.join(dir, `${String(i).padStart(2, "0")}.png`);
        await sharp(buf).extract({ left: 0, top, width: meta.width!, height: h }).png().toFile(t);
        tiles.push(t);
        if (top + h >= meta.height!) break;
      }
      row.tiles = tiles;
    }
    inventory.push(row);
  }
  await mkdir(OUT, { recursive: true });
  await writeFile(path.join(OUT, "inventory.json"), JSON.stringify(inventory, null, 2));
  const dups = inventory.filter((r) => r.duplicateOf);
  console.log(JSON.stringify({ files: inventory.length, exactDuplicates: dups.map((d) => `${d.file} = ${d.duplicateOf}`), tiles: inventory.reduce((n, r) => n + (r.tiles as string[]).length, 0) }, null, 2));
}
main();
