/**
 * Publish the posts kept in content/blog/*.md (cover: content/blog/covers/<slug>.webp).
 *
 *   npm run blog:seed                 dry run: checks every file, changes nothing
 *   npm run blog:seed -- --publish    adds the posts that are not in the database yet, as published
 *   npm run blog:seed -- --draft      the same, as drafts
 *   add --update                      also overwrite existing posts with the file (edits made in Admin → Blog are lost)
 *
 * Safe to re-run: without --update a post that exists (same slug) is never touched. Uses the same validation and image
 * checks as the admin editor. DATABASE_URL picks the database; uploads go to the configured storage.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { pool, query } from "../src/lib/db";
import { blogPostSchema, fieldErrors } from "../src/lib/content/content-schema";
import { savePost } from "../src/lib/content/store";

const args = process.argv.slice(2);
const status = args.includes("--publish") ? "published" : args.includes("--draft") ? "draft" : null;
const update = args.includes("--update");
const dir = path.resolve("content/blog");

function parse(file: string) {
  const m = readFileSync(path.join(dir, file), "utf8").replace(/\r\n/g, "\n").match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  if (!m) throw new Error(`${file}: no header between --- lines`);
  const h: Record<string, string> = {};
  for (const line of m[1].split("\n")) {
    const i = line.indexOf(":");
    if (i > 0) h[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return { h, body: m[2].trim() };
}

async function main() {
  const files = readdirSync(dir).filter((f) => f.endsWith(".md")).sort((a, b) => Number(parse(a).h.order ?? 99) - Number(parse(b).h.order ?? 99));
  let bad = 0;
  for (const [i, f] of files.entries()) {
    const slug = f.slice(0, -3);
    const { h, body } = parse(f);
    const raw = {
      title: h.title, slug, excerpt: h.excerpt, body, authorName: h.author ?? "Vantique Properties", status: status ?? "draft", publishedAt: h.date ?? "",
      category: h.category, tags: h.tags, metaTitle: h.metaTitle, metaDescription: h.metaDescription, featured: h.featured === "yes",
      coverAlt: h.coverAlt, coverCredit: "Vantique Properties", coverRights: "owned",
    };
    const coverFile = path.join(dir, "covers", `${slug}.webp`);
    const cover = existsSync(coverFile) ? readFileSync(coverFile) : null;
    const v = blogPostSchema.safeParse(raw);
    if (!v.success || !cover) {
      bad++;
      console.error(`✗ ${slug}: ${v.success ? "no cover image" : JSON.stringify(fieldErrors(v.error.issues))}`);
      continue;
    }
    const [old] = await query<{ id: number }>("SELECT id FROM blog_posts WHERE slug = ?", [slug]);
    if (old && !update) { console.log(`= ${slug}: already there, left as it is`); continue; }
    if (!status) { console.log(`✓ ${slug}: would be ${old ? "updated" : "added"} (${i + 1}/${files.length})`); continue; }
    const r = await savePost(old ? Number(old.id) : null, raw, { cover, actorId: null });
    if (!r.ok) { bad++; console.error(`✗ ${slug}: ${JSON.stringify(r)}`); } else console.log(`✓ ${slug}: ${old ? "updated" : "added"} as ${status}`);
  }
  if (!status) console.log("Dry run: nothing was changed. Add --publish or --draft.");
  if (bad) process.exitCode = 1;
}

main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => pool().end());
