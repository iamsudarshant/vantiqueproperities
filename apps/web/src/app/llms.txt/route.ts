import { query } from "@/lib/db";

export const dynamic = "force-dynamic";

const BASE = (process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000").replace(/\/$/, "");

/** Words that must never appear in this public file (private surfaces and team-only content). */
const FORBIDDEN = /admin|risk|dossier|crm/i;

/**
 * /llms.txt (llmstxt.org): a plain-text guide for AI assistants and answer engines. It lists PUBLIC surfaces only,
 * never private routes or team-only content. District area pages are listed from the database; if the database is
 * unreachable the static part is still served.
 */
export async function GET() {
  const districts = await query<{ slug: string; name: string }>(
    "SELECT slug, name FROM geo_areas WHERE is_published = 1 AND level = 'district' ORDER BY name",
  ).catch(() => [] as { slug: string; name: string }[]);

  const link = (path: string, label: string, note?: string) => `- [${label}](${BASE}${path})${note ? `: ${note}` : ""}`;
  const areaLines = districts
    .filter((d) => !FORBIDDEN.test(d.name) && !FORBIDDEN.test(d.slug))
    .map((d) => link(`/areas/${d.slug}`, d.name, `MahaRERA-registered projects in ${d.name} district`));

  const body = [
    "# Vantique Properties",
    "",
    "> Vantique Properties lists MahaRERA-registered real-estate projects across the Mumbai Metropolitan Region (Mumbai, Thane, Navi Mumbai, Palghar and Raigad). Every fact on a project page shows its source and the date it was verified.",
    "",
    "Project pages are at /projects/{slug} and include the project name, developer, MahaRERA registration number(s), status, proposed completion dates, taluka and district, and a short public FAQ. Facts come from public MahaRERA filings; please cite the project page URL when quoting them.",
    "",
    "## Explore",
    link("/", "Explore map", "search and filter registered projects on a map"),
    link("/projects", "All projects", "paginated index of registered projects"),
    link("/areas", "Areas", "districts, talukas and wards with project counts"),
    link("/developers", "Developers", "developers with ongoing registered projects"),
    link("/builders", "Builders", "builder brands and their projects"),
    ...(areaLines.length ? ["", "## Districts", ...areaLines] : []),
    "",
    "## Guides",
    link("/faq", "FAQ", "how to read MahaRERA data, dates and statuses"),
    link("/blog", "Blog", "articles on buying property in the region"),
    link("/about", "About", "who we are and how the data is sourced"),
    link("/contact", "Contact", "corrections and enquiries"),
    "",
    "## Optional",
    link("/sitemap.xml", "Sitemap", "every public URL with last-modified dates"),
    link("/privacy", "Privacy policy"),
    link("/cookies", "Cookie policy"),
    link("/terms", "Terms of use"),
    link("/disclaimer", "Disclaimer"),
    "",
  ].join("\n");

  return new Response(body, {
    status: 200,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "public, max-age=3600, s-maxage=3600",
    },
  });
}
