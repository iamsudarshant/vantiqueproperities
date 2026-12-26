import { listPublishedPosts } from "@/lib/content/store";

export const dynamic = "force-dynamic";

const SITE = (process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000").replace(/\/$/, "");
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");

/** RSS 2.0 feed of published posts. */
export async function GET() {
  const posts = await listPublishedPosts(50).catch(() => []);
  const items = posts
    .map((p) => {
      const url = `${SITE}/blog/${p.slug}`;
      const date = p.publishedAt ? new Date(`${p.publishedAt.replace(" ", "T")}Z`).toUTCString() : "";
      return `<item><title>${esc(p.title)}</title><link>${esc(url)}</link><guid isPermaLink="true">${esc(url)}</guid>${date ? `<pubDate>${date}</pubDate>` : ""}${p.excerpt ? `<description>${esc(p.excerpt)}</description>` : ""}</item>`;
    })
    .join("");
  const xml = `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>Vantique Properties blog</title><link>${esc(`${SITE}/blog`)}</link><description>Guides and updates from Vantique Properties.</description><language>en-IN</language>${items}</channel></rss>`;
  return new Response(xml, { headers: { "Content-Type": "application/rss+xml; charset=utf-8", "Cache-Control": "public, max-age=600" } });
}
