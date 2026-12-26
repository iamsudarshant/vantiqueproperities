import type { MetadataRoute } from "next";
import { query } from "@/lib/db";
import { listPublishedPosts } from "@/lib/content/store";

export const dynamic = "force-dynamic";

const BASE = (process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000").replace(/\/$/, "");

/** MySQL DATETIME ("YYYY-MM-DD HH:MM:SS", UTC) or Date -> Date; undefined when missing or unparseable. */
function lastMod(v: string | Date | null | undefined): Date | undefined {
  if (!v) return undefined;
  const d = v instanceof Date ? v : new Date(`${String(v).replace(" ", "T")}Z`);
  return Number.isNaN(d.getTime()) ? undefined : d;
}

/**
 * Sitemap: home, the /projects and /areas indexes, content pages (about, legal, FAQ, contact, careers, blog + posts), area pages, developers with ongoing
 * projects, and ongoing/extended projects.
 * (~10k URLs - under the 50k-per-sitemap limit.)
 */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const [projects, devs, areas, posts, builders] = await Promise.all([
    query<{ slug: string; updated_at: string }>(
      "SELECT slug, updated_at FROM projects WHERE is_published = 1 AND derived_status IN ('ongoing','ongoing_extended') ORDER BY id",
    ),
    query<{ slug: string; updated_at: string | null }>(
      `SELECT d.slug, GREATEST(d.updated_at, MAX(p.updated_at)) updated_at FROM developers d JOIN projects p ON p.developer_id = d.id
        WHERE p.is_published = 1 AND p.derived_status IN ('ongoing','ongoing_extended') GROUP BY d.id, d.slug, d.updated_at`,
    ),
    query<{ slug: string; parent_slug: string | null; level: string; updated_at: string | null }>(
      `SELECT a.slug, pa.slug parent_slug, a.level, a.updated_at FROM geo_areas a LEFT JOIN geo_areas pa ON pa.id = a.parent_id
        WHERE a.is_published = 1 AND a.level IN ('district','taluka','ward')`,
    ),
    listPublishedPosts(1000).catch(() => []),
    query<{ slug: string; updated_at: string | null }>("SELECT slug, updated_at FROM builders WHERE is_published = 1 ORDER BY id").catch(() => []), // [] until migration 031
  ]);
  const content = (path: string, priority: number, changeFrequency: "weekly" | "monthly" | "yearly") => ({ url: `${BASE}${path}`, changeFrequency, priority });
  return [
    { url: `${BASE}/`, changeFrequency: "daily", priority: 1 },
    { url: `${BASE}/projects`, changeFrequency: "daily", priority: 0.8 },
    { url: `${BASE}/areas`, changeFrequency: "weekly", priority: 0.7 },
    { url: `${BASE}/developers`, changeFrequency: "weekly", priority: 0.6 },
    content("/about", 0.5, "monthly"),
    content("/faq", 0.5, "monthly"),
    content("/contact", 0.4, "yearly"),
    content("/consultation", 0.4, "yearly"),
    content("/careers", 0.3, "weekly"),
    content("/blog", 0.5, "weekly"),
    content("/privacy", 0.2, "yearly"),
    content("/cookies", 0.2, "yearly"),
    content("/terms", 0.2, "yearly"),
    content("/disclaimer", 0.2, "yearly"),
    ...posts.map((p) => ({ url: `${BASE}/blog/${p.slug}`, lastModified: new Date(`${p.updatedAt.replace(" ", "T")}Z`), changeFrequency: "monthly" as const, priority: 0.5 })),
    ...areas.map((a) => ({
      url: a.level === "district" ? `${BASE}/areas/${a.slug}` : `${BASE}/areas/${a.parent_slug}/${a.slug}`,
      lastModified: lastMod(a.updated_at),
      changeFrequency: "weekly" as const,
      priority: 0.7,
    })),
    { url: `${BASE}/builders`, changeFrequency: "weekly", priority: 0.6 },
    ...builders.map((b) => ({ url: `${BASE}/builders/${b.slug}`, lastModified: lastMod(b.updated_at), changeFrequency: "weekly" as const, priority: 0.5 })),
    ...devs.map((d) => ({ url: `${BASE}/developers/${d.slug}`, lastModified: lastMod(d.updated_at), changeFrequency: "weekly" as const, priority: 0.5 })),
    ...projects.map((p) => ({ url: `${BASE}/projects/${p.slug}`, lastModified: lastMod(p.updated_at), changeFrequency: "weekly" as const, priority: 0.8 })),
  ];
}
