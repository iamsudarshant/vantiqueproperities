/**
 * Site content against a real test database (runs only with TEST_DATABASE_URL; the database name must end with _test
 * and is recreated + migrated):
 *  - settings: validation, save, clear, audit log row; blank values are not returned
 *  - blog: seeded drafts are never public; publish / schedule / slug clash / cover rights / delete (+ audit)
 *  - careers: only "open" roles are public
 *  - contact: stored through the enquiry flow with its subject (no SMTP needed)
 */
import { resetTestDatabase } from "@/test/pg-test-db";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const TEST_URL = process.env.TEST_DATABASE_URL;

describe.skipIf(!TEST_URL)("site content (integration)", () => {
  let db: typeof import("../db");
  let settings: typeof import("./settings");
  let store: typeof import("./store");
  let enquiries: typeof import("../enquiries");
  let editorId = 0;

  beforeAll(async () => {
    await resetTestDatabase(TEST_URL);
    process.env.DATABASE_URL = TEST_URL;
    process.env.AUTH_SECRET ??= "integration-test-secret-0123456789abcdef";
    db = await import("../db");
    settings = await import("./settings");
    store = await import("./store");
    enquiries = await import("../enquiries");
    editorId = (await db.execute("INSERT INTO users (email, role) VALUES ('editor@example.test', 'editor')")).insertId;
  }, 180_000);

  afterAll(async () => {
    await db?.pool().end();
  });

  const auditRows = async (action: string) => db.query<{ actor_id: number; diff_json: string }>("SELECT actor_id, diff_json FROM audit_log WHERE action = ? ORDER BY id", [action]);

  it("settings: rejects invalid input without writing; saves, audits and clears", async () => {
    const bad = await settings.saveSiteSettings({ contact_email: "nope" }, editorId);
    expect(bad.ok).toBe(false);
    expect(await db.query("SELECT 1 FROM site_settings")).toHaveLength(0);

    const r = await settings.saveSiteSettings({ company_legal_name: "Example Realty LLP", contact_email: "Hello@Example.test", registered_address: "" }, editorId);
    expect(r).toEqual({ ok: true, changed: ["company_legal_name", "contact_email"] });
    expect(await settings.getSiteSettings()).toEqual({ company_legal_name: "Example Realty LLP", contact_email: "hello@example.test" });
    const [a] = await auditRows("site_settings.update");
    expect(Number(a.actor_id)).toBe(editorId);
    expect(JSON.parse(a.diff_json)).toEqual({ company_legal_name: { from: null, to: "Example Realty LLP" }, contact_email: { from: null, to: "hello@example.test" } });

    // Unchanged save: no audit row. Clearing a value deletes it.
    expect(await settings.saveSiteSettings({ company_legal_name: "Example Realty LLP", contact_email: "hello@example.test" }, editorId)).toEqual({ ok: true, changed: [] });
    expect(await auditRows("site_settings.update")).toHaveLength(1);
    await settings.saveSiteSettings({ company_legal_name: "Example Realty LLP" }, editorId);
    expect(await settings.getSiteSettings()).toEqual({ company_legal_name: "Example Realty LLP" });

    const list = await settings.getGoLiveChecklist();
    expect(list.find((c) => c.id === "company_legal_name")?.done).toBe(true);
    expect(list.find((c) => c.id === "contact_email")?.done).toBe(false);
    expect(list.find((c) => c.id === "legal_review")?.done).toBe(false);
  });

  it("blog: seeded posts are drafts and never public", async () => {
    const all = await store.adminListPosts();
    expect(all.length).toBeGreaterThanOrEqual(2);
    expect(all.every((p) => p.status === "draft")).toBe(true);
    expect(await store.listPublishedPosts()).toEqual([]);
    expect(await store.getPublishedPost("how-to-check-a-maharera-registration")).toBeNull();
  });

  it("blog: publish, schedule, slug clash, cover rights, delete", async () => {
    const body = "A short guide with **bold** text and enough words to pass validation.";
    const pub = await store.savePost(null, { title: "Integration post", body, status: "published", authorName: "Team" }, { actorId: editorId });
    expect(pub.ok).toBe(true);
    if (!pub.ok) return;
    expect((await store.listPublishedPosts()).map((p) => p.slug)).toEqual(["integration-post"]);
    expect((await store.getPublishedPost("integration-post"))?.authorName).toBe("Team");

    const future = await store.savePost(null, { title: "Future post", body, status: "published", publishedAt: "2999-01-01" }, { actorId: editorId });
    expect(future.ok).toBe(true);
    expect(await store.getPublishedPost("future-post")).toBeNull();
    expect((await store.adminListPosts()).find((p) => p.slug === "future-post")?.live).toBe(false);

    const clash = await store.savePost(null, { title: "Integration post", body, status: "draft" }, { actorId: editorId });
    expect(clash).toEqual({ ok: false, errors: { slug: expect.any(String) } });

    const img = await sharp({ create: { width: 900, height: 450, channels: 3, background: { r: 120, g: 96, b: 40 } } }).png().toBuffer();
    const noCredit = await store.savePost(pub.id, { title: "Integration post", body, status: "published" }, { actorId: editorId, cover: img });
    expect(noCredit.ok).toBe(false);
    if (!noCredit.ok) expect(Object.keys(noCredit.errors).sort()).toEqual(["coverAlt", "coverCredit", "coverRights"]);

    const withCover = await store.savePost(pub.id, { title: "Integration post", body, status: "published", coverAlt: "Brass texture", coverCredit: "Generated test image", coverRights: "owned" }, { actorId: editorId, cover: img });
    expect(withCover.ok).toBe(true);
    const p = await store.getPublishedPost("integration-post");
    expect(p?.cover).toMatchObject({ width: 900, height: 450, credit: "Generated test image", rights: "owned" });
    expect(p?.cover?.url).toMatch(/\.webp$/);

    const notImage = await store.savePost(pub.id, { title: "Integration post", body, status: "published", coverAlt: "x", coverCredit: "y", coverRights: "owned" }, { actorId: editorId, cover: Buffer.from("<svg onload=alert(1)>") });
    expect(notImage).toEqual({ ok: false, errors: { cover: expect.stringMatching(/PNG, JPEG or WebP/) } });

    expect(await store.deletePost(pub.id, editorId)).toBe(true);
    expect(await store.listPublishedPosts()).toEqual([]);
    expect((await auditRows("blog_post.create")).length).toBe(2);
    expect((await auditRows("blog_post.delete")).length).toBe(1);
  });

  it("blog: category, tags, SEO fields, views, quick publish, duplicate, related posts", async () => {
    const body = "Enough words for a body that passes validation in this test.";
    const make = async (title: string, extra: Record<string, unknown>) => {
      const r = await store.savePost(null, { title, body, status: "published", ...extra }, { actorId: editorId });
      if (!r.ok) throw new Error(JSON.stringify(r));
      return r.id;
    };
    const a = await make("Alpha", { category: "Money and taxes", tags: "GST, stamp duty, gst", metaTitle: "Alpha for search", metaDescription: "Short", publishedAt: "2026-01-01" });
    const b = await make("Beta", { category: "Money and taxes", publishedAt: "2026-01-02" });
    const c = await make("Gamma", { category: "Market data", publishedAt: "2026-01-03" });
    expect(await store.adminGetPost(a)).toMatchObject({ category: "Money and taxes", tags: ["GST", "stamp duty"], metaTitle: "Alpha for search", metaDescription: "Short", featured: false, views: 0 });
    expect((await store.savePost(null, { title: "Bad", body, status: "draft", category: "Nope" }, { actorId: editorId })).ok).toBe(false);

    // Featured first, then newest; related: same category first.
    await store.savePost(a, { title: "Alpha", slug: "alpha", body, status: "published", publishedAt: "2026-01-01", category: "Money and taxes", featured: "1" }, { actorId: editorId });
    expect((await store.listPublishedPosts()).map((p) => p.slug)).toEqual(["alpha", "gamma", "beta"]);
    const alpha = (await store.getPublishedPost("alpha"))!;
    expect((await store.relatedPosts(alpha)).map((p) => p.slug)).toEqual(["beta", "gamma"]);

    // Views count only while the post is public.
    expect(await store.countPostView(b)).toBe(true);
    await store.setPostStatus(b, "draft", editorId);
    expect(await store.getPublishedPost("beta")).toBeNull();
    expect(await store.countPostView(b)).toBe(false);
    await store.setPostStatus(b, "published", editorId);
    expect(await store.getPublishedPost("beta")).toMatchObject({ views: 1, publishedAt: expect.stringMatching(/^2026-01-02/) });

    const copy = await store.duplicatePost(c, editorId);
    const copy2 = await store.duplicatePost(c, editorId);
    expect(await store.adminGetPost(copy!)).toMatchObject({ slug: "gamma-copy", status: "draft", category: "Market data", views: 0 });
    expect((await store.adminGetPost(copy2!))?.slug).toBe("gamma-copy-2");
    for (const id of [a, b, c, copy!, copy2!]) await store.deletePost(id, editorId);
  });

  it("careers: only open roles are public", async () => {
    const draft = await store.saveCareer(null, { title: "Draft role", employmentType: "full_time", status: "draft" }, editorId);
    const open = await store.saveCareer(null, { title: "Open role", employmentType: "contract", status: "open", location: "Thane" }, editorId);
    expect(draft.ok && open.ok).toBe(true);
    expect((await store.listOpenRoles()).map((r) => r.title)).toEqual(["Open role"]);
    if (open.ok) await store.saveCareer(open.id, { title: "Open role", employmentType: "contract", status: "closed" }, editorId);
    expect(await store.listOpenRoles()).toEqual([]);
    expect((await auditRows("career.update")).length).toBe(1);
  });

  it("contact: stored as an enquiry with its subject, even without SMTP", async () => {
    const id = await enquiries.createEnquiry(
      { name: "Asha Rao", email: "asha@example.test", phone: undefined, subject: "Report a data correction", message: "Completion date looks wrong.", enquiryType: "general", consent: true, pageUrl: "/contact" },
      { ip: "203.0.113.5", userId: null, referrer: null },
    );
    const [row] = await db.query<{ subject: string; message: string; page_url: string; ip_hash: string; consent: number }>("SELECT subject, message, page_url, ip_hash, consent FROM enquiries WHERE id = ?", [id]);
    expect(row).toMatchObject({ subject: "Report a data correction", message: "Completion date looks wrong.", page_url: "/contact" });
    expect(row.ip_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(row.ip_hash).not.toContain("203.0.113.5");
  });
});
