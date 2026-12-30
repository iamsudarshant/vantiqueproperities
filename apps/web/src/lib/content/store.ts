import "server-only";
import { randomBytes } from "node:crypto";
import sharp from "sharp";
import { execute, pool, query } from "../db";
import { sniffType } from "../media";
import { deleteFile, putFile } from "../storage";
import { blogPostSchema, careerSchema, coverProblems, fieldErrors, parseTags, slugify, type CoverRights } from "./content-schema";

/* ================================================================ blog */

export type BlogPost = {
  id: number; slug: string; title: string; excerpt: string | null; body: string; authorName: string | null;
  status: "draft" | "published"; publishedAt: string | null; updatedAt: string; createdAt: string;
  /** Publicly visible now (published and the publish time has arrived). */
  live: boolean;
  category: string | null; tags: string[]; metaTitle: string | null; metaDescription: string | null; featured: boolean; views: number;
  cover: { url: string; width: number | null; height: number | null; alt: string | null; credit: string | null; rights: CoverRights | null; key: string | null } | null;
};

type PostRow = {
  id: number; slug: string; title: string; excerpt: string | null; body_md: string; author_name: string | null; status: "draft" | "published";
  published_at: string | null; updated_at: string; created_at: string; cover_url: string | null; cover_key: string | null; cover_width: number | null;
  cover_height: number | null; cover_alt: string | null; cover_credit: string | null; cover_rights: CoverRights | null; live: number;
  category: string | null; tags: string | null; meta_title: string | null; meta_description: string | null; is_featured: number; view_count: number;
};

/** Public visibility: published and the publish time has arrived (a future date schedules the post). */
const PUBLIC = "status = 'published' AND published_at IS NOT NULL AND published_at <= UTC_TIMESTAMP()";
const POST_COLS = `(${PUBLIC}) AS live, id, slug, title, excerpt, body_md, author_name, status, published_at, updated_at, created_at, cover_url, cover_key, cover_width, cover_height, cover_alt, cover_credit, cover_rights, category, tags, meta_title, meta_description, is_featured, view_count`;

function toPost(r: PostRow): BlogPost {
  return {
    id: Number(r.id), slug: r.slug, title: r.title, excerpt: r.excerpt, body: r.body_md, authorName: r.author_name, status: r.status,
    publishedAt: r.published_at, updatedAt: r.updated_at, createdAt: r.created_at, live: Number(r.live) === 1,
    category: r.category, tags: parseTags(r.tags), metaTitle: r.meta_title, metaDescription: r.meta_description, featured: Number(r.is_featured) === 1, views: Number(r.view_count),
    cover: r.cover_url
      ? { url: r.cover_url, key: r.cover_key, width: r.cover_width == null ? null : Number(r.cover_width), height: r.cover_height == null ? null : Number(r.cover_height), alt: r.cover_alt, credit: r.cover_credit, rights: r.cover_rights }
      : null,
  };
}

export async function listPublishedPosts(limit = 100): Promise<BlogPost[]> {
  const rows = await query<PostRow>(`SELECT ${POST_COLS} FROM blog_posts WHERE ${PUBLIC} ORDER BY is_featured DESC, published_at DESC, id DESC LIMIT ?`, [limit]);
  return rows.map(toPost);
}

export async function getPublishedPost(slug: string): Promise<BlogPost | null> {
  if (!/^[a-z0-9-]{1,160}$/.test(slug)) return null;
  const [r] = await query<PostRow>(`SELECT ${POST_COLS} FROM blog_posts WHERE slug = ? AND ${PUBLIC}`, [slug]);
  return r ? toPost(r) : null;
}

export async function adminListPosts(): Promise<BlogPost[]> {
  return (await query<PostRow>(`SELECT ${POST_COLS} FROM blog_posts ORDER BY status = 'draft' DESC, COALESCE(published_at, updated_at) DESC, id DESC LIMIT 500`)).map(toPost);
}

export async function adminGetPost(id: number): Promise<BlogPost | null> {
  const [r] = await query<PostRow>(`SELECT ${POST_COLS} FROM blog_posts WHERE id = ?`, [id]);
  return r ? toPost(r) : null;
}

/** Up to `n` other public posts: same category first, then shared tags, then newest. */
export async function relatedPosts(post: BlogPost, n = 3): Promise<BlogPost[]> {
  const tags = new Set(post.tags.map((t) => t.toLowerCase()));
  const score = (p: BlogPost) => (p.category && p.category === post.category ? 2 : 0) + p.tags.filter((t) => tags.has(t.toLowerCase())).length;
  return (await listPublishedPosts()).filter((p) => p.id !== post.id).map((p) => ({ p, s: score(p) })).sort((a, b) => b.s - a.s).slice(0, n).map((x) => x.p);
}

/** Adds one to a public post's view count (aggregate only; nothing about the visitor is stored). */
export async function countPostView(id: number): Promise<boolean> {
  return (await execute(`UPDATE blog_posts SET view_count = view_count + 1 WHERE id = ? AND ${PUBLIC}`, [id])).affectedRows > 0;
}

/** Quick publish / move back to draft from the list. A post published without a date gets "now". */
export async function setPostStatus(id: number, status: "draft" | "published", actorId: number): Promise<BlogPost | null> {
  const p = await adminGetPost(id);
  if (!p) return null;
  if (p.status === status) return p;
  await execute("UPDATE blog_posts SET status = ?, published_at = COALESCE(published_at, IF(? = 'published', UTC_TIMESTAMP(), NULL)), updated_by = ?, updated_at = UTC_TIMESTAMP() WHERE id = ?", [status, status, actorId, id]);
  await audit(actorId, "blog_post.update", "blog_post", id, { slug: p.slug, title: p.title, status, from: { slug: p.slug, status: p.status } });
  return p;
}

/** Copies a post's text into a new draft (without the cover file). */
export async function duplicatePost(id: number, actorId: number): Promise<number | null> {
  const p = await adminGetPost(id);
  if (!p) return null;
  const base = `${slugify(p.slug).slice(0, 110)}-copy`;
  const taken = new Set((await query<{ slug: string }>("SELECT slug FROM blog_posts WHERE slug LIKE ?", [`${base}%`])).map((r) => r.slug));
  let slug = base;
  for (let n = 2; taken.has(slug); n++) slug = `${base}-${n}`;
  const r = await savePost(null, {
    title: `${p.title.slice(0, 190)} (copy)`, slug, excerpt: p.excerpt ?? "", body: p.body, authorName: p.authorName ?? "", status: "draft",
    category: p.category ?? "", tags: p.tags.join(", "), metaTitle: p.metaTitle ?? "", metaDescription: p.metaDescription ?? "",
  }, { actorId });
  return r.ok ? r.id : null;
}

/** Stores an image for use inside a post. Same checks and re-encoding as a cover. */
export async function saveBodyImage(buf: Buffer, actorId: number): Promise<{ ok: true; url: string } | { ok: false; error: string }> {
  const c = await processCover(buf);
  if (!c.ok) return c;
  const stored = await putFile(`blog/inline-${randomBytes(8).toString("hex")}.webp`, c.body, "image/webp");
  await audit(actorId, "blog_post.image", "blog_post", 0, { key: stored.key, bytes: c.body.length });
  return { ok: true, url: stored.url };
}

async function audit(actorId: number | null, action: string, entityType: string, entityId: number, diff: unknown) {
  await execute("INSERT INTO audit_log (actor_id, action, entity_type, entity_id, diff_json) VALUES (?, ?, ?, ?, ?)", [actorId, action, entityType, String(entityId), JSON.stringify(diff)]);
}

export const MAX_COVER_BYTES = 8 * 1024 * 1024;

/** Re-encodes an uploaded cover (PNG/JPEG/WebP only) to WebP ≤ 1600 px wide, stripping metadata. */
export async function processCover(buf: Buffer): Promise<{ ok: true; body: Buffer; width: number; height: number } | { ok: false; error: string }> {
  if (buf.length === 0) return { ok: false, error: "The file is empty." };
  if (buf.length > MAX_COVER_BYTES) return { ok: false, error: "The image must be 8 MB or smaller." };
  const t = sniffType(buf);
  if (!t || !["image/png", "image/jpeg", "image/webp"].includes(t.mime)) return { ok: false, error: "Upload a PNG, JPEG or WebP image." };
  try {
    const { data, info } = await sharp(buf, { limitInputPixels: 60_000_000 }).rotate().resize({ width: 1600, withoutEnlargement: true }).webp({ quality: 82 }).toBuffer({ resolveWithObject: true });
    if (info.width < 600) return { ok: false, error: "Use an image at least 600 px wide." };
    return { ok: true, body: data, width: info.width, height: info.height };
  } catch {
    return { ok: false, error: "The image could not be read." };
  }
}

export type SavePostResult = { ok: true; id: number; slug: string } | { ok: false; errors: Record<string, string> };

/**
 * Creates (id = null) or updates a post. `cover` is a new upload (replaces any existing one); `removeCover` drops it.
 * A post being published without a date gets "now"; a future date schedules it.
 */
export async function savePost(
  id: number | null,
  raw: Record<string, unknown>,
  opts: { cover?: Buffer | null; removeCover?: boolean; actorId: number | null },
): Promise<SavePostResult> {
  const parsed = blogPostSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, errors: fieldErrors(parsed.error.issues) };
  const v = parsed.data;
  const existing = id ? await adminGetPost(id) : null;
  if (id && !existing) return { ok: false, errors: { form: "Post not found." } };

  const keepsCover = !!existing?.cover && !opts.removeCover && !opts.cover;
  const willHaveCover = keepsCover || !!opts.cover;
  const coverErr = coverProblems(v, willHaveCover);
  if (Object.keys(coverErr).length) return { ok: false, errors: coverErr };

  const [dupe] = await query<{ id: number }>("SELECT id FROM blog_posts WHERE slug = ? AND id <> ?", [v.slug, id ?? 0]);
  if (dupe) return { ok: false, errors: { slug: "Another post already uses this slug." } };

  let newCover: { key: string; url: string; width: number; height: number } | null = null;
  if (opts.cover) {
    const c = await processCover(opts.cover);
    if (!c.ok) return { ok: false, errors: { cover: c.error } };
    const stored = await putFile(`blog/${v.slug.slice(0, 60)}-${randomBytes(6).toString("hex")}.webp`, c.body, "image/webp");
    newCover = { key: stored.key, url: stored.url, width: c.width, height: c.height };
  }

  // Publish time: explicit date (00:00 UTC that day), else keep the existing one, else now when publishing.
  const publishedAt = v.publishedAt ? `${v.publishedAt} 00:00:00` : existing?.publishedAt ?? null;
  const coverCols = newCover
    ? { cover_key: newCover.key, cover_url: newCover.url, cover_width: newCover.width, cover_height: newCover.height }
    : keepsCover
      ? null
      : { cover_key: null, cover_url: null, cover_width: null, cover_height: null };
  const coverMeta = willHaveCover ? { cover_alt: v.coverAlt, cover_credit: v.coverCredit, cover_rights: v.coverRights ?? null } : { cover_alt: null, cover_credit: null, cover_rights: null };

  const conn = await pool().getConnection();
  let postId = id ?? 0;
  try {
    await conn.beginTransaction();
    const cols: Record<string, unknown> = {
      slug: v.slug, title: v.title, excerpt: v.excerpt, body_md: v.body, author_name: v.authorName, status: v.status,
      category: v.category ?? null, tags: v.tags, meta_title: v.metaTitle, meta_description: v.metaDescription, is_featured: v.featured ? 1 : 0, ...coverMeta, ...(coverCols ?? {}), updated_by: opts.actorId,
    };
    const names = Object.keys(cols);
    const pubSql = v.status === "published" ? (publishedAt ? "?" : "UTC_TIMESTAMP()") : "?";
    const pubParam = v.status === "published" ? (publishedAt ? [publishedAt] : []) : [publishedAt];
    if (id) {
      await conn.query(`UPDATE blog_posts SET ${names.map((n) => `${n} = ?`).join(", ")}, updated_at = UTC_TIMESTAMP(), published_at = ${pubSql} WHERE id = ?`, [...names.map((n) => cols[n]), ...pubParam, id]);
    } else {
      const [res] = await conn.query(
        `INSERT INTO blog_posts (${names.join(", ")}, created_by, published_at) VALUES (${names.map(() => "?").join(", ")}, ?, ${pubSql})`,
        [...names.map((n) => cols[n]), opts.actorId, ...pubParam],
      );
      postId = (res as { insertId: number }).insertId;
    }
    await conn.query("INSERT INTO audit_log (actor_id, action, entity_type, entity_id, diff_json) VALUES (?, ?, 'blog_post', ?, ?)", [
      opts.actorId, id ? "blog_post.update" : "blog_post.create", String(postId),
      JSON.stringify({ slug: v.slug, title: v.title, status: v.status, from: existing ? { slug: existing.slug, status: existing.status } : null, cover: newCover ? "uploaded" : keepsCover ? "kept" : existing?.cover ? "removed" : null }),
    ]);
    await conn.commit();
  } catch (e) {
    await conn.rollback().catch(() => {});
    if (newCover) await deleteFile(newCover.key).catch(() => {});
    throw e;
  } finally {
    conn.release();
  }
  if (existing?.cover?.key && !keepsCover) await deleteFile(existing.cover.key).catch(() => {});
  return { ok: true, id: postId, slug: v.slug };
}

export async function deletePost(id: number, actorId: number): Promise<boolean> {
  const p = await adminGetPost(id);
  if (!p) return false;
  await execute("DELETE FROM blog_posts WHERE id = ?", [id]);
  await audit(actorId, "blog_post.delete", "blog_post", id, { slug: p.slug, title: p.title, status: p.status });
  if (p.cover?.key) await deleteFile(p.cover.key).catch(() => {});
  return true;
}

/* ================================================================ careers */

export type Career = {
  id: number; title: string; location: string | null; employmentType: "full_time" | "part_time" | "contract" | "internship"; summary: string | null;
  body: string | null; status: "draft" | "open" | "closed"; sortOrder: number; updatedAt: string;
};
type CareerRow = { id: number; title: string; location: string | null; employment_type: Career["employmentType"]; summary: string | null; body_md: string | null; status: Career["status"]; sort_order: number; updated_at: string };
const CAREER_COLS = "id, title, location, employment_type, summary, body_md, status, sort_order, updated_at";
const toCareer = (r: CareerRow): Career => ({
  id: Number(r.id), title: r.title, location: r.location, employmentType: r.employment_type, summary: r.summary, body: r.body_md, status: r.status, sortOrder: Number(r.sort_order), updatedAt: r.updated_at,
});

export async function listOpenRoles(): Promise<Career[]> {
  return (await query<CareerRow>(`SELECT ${CAREER_COLS} FROM career_openings WHERE status = 'open' ORDER BY sort_order, id DESC`)).map(toCareer);
}
export async function adminListCareers(): Promise<Career[]> {
  return (await query<CareerRow>(`SELECT ${CAREER_COLS} FROM career_openings ORDER BY FIELD(status, 'open', 'draft', 'closed'), sort_order, id DESC LIMIT 500`)).map(toCareer);
}
export async function adminGetCareer(id: number): Promise<Career | null> {
  const [r] = await query<CareerRow>(`SELECT ${CAREER_COLS} FROM career_openings WHERE id = ?`, [id]);
  return r ? toCareer(r) : null;
}

export async function saveCareer(id: number | null, raw: Record<string, unknown>, actorId: number): Promise<{ ok: true; id: number } | { ok: false; errors: Record<string, string> }> {
  const parsed = careerSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, errors: fieldErrors(parsed.error.issues) };
  const v = parsed.data;
  const params = [v.title, v.location, v.employmentType, v.summary, v.body, v.status, v.sortOrder, actorId];
  let cid = id ?? 0;
  if (id) {
    const res = await execute("UPDATE career_openings SET title = ?, location = ?, employment_type = ?, summary = ?, body_md = ?, status = ?, sort_order = ?, updated_by = ? WHERE id = ?", [...params, id]);
    if (res.affectedRows === 0) return { ok: false, errors: { form: "Opening not found." } };
  } else {
    cid = (await execute("INSERT INTO career_openings (title, location, employment_type, summary, body_md, status, sort_order, updated_by, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", [...params, actorId])).insertId;
  }
  await audit(actorId, id ? "career.update" : "career.create", "career_opening", cid, { title: v.title, status: v.status });
  return { ok: true, id: cid };
}

export async function deleteCareer(id: number, actorId: number): Promise<boolean> {
  const c = await adminGetCareer(id);
  if (!c) return false;
  await execute("DELETE FROM career_openings WHERE id = ?", [id]);
  await audit(actorId, "career.delete", "career_opening", id, { title: c.title, status: c.status });
  return true;
}
