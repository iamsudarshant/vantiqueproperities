import { expect, test, type APIRequestContext } from "@playwright/test";
import { cleanupVantique, SEED, seedVantique } from "./seed-vantique";

/**
 * F6 (spec §9): robots, sitemap, llms.txt and JSON-LD. Every `application/ld+json` block must parse and can never
 * contain a literal "</" (script breakout). The public project page must not expose coordinates or the street address
 * in its structured data (owner decision 2), but keeps the MahaRERA id, the FAQ and the social metadata.
 */

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  await seedVantique();
});
test.afterAll(async () => {
  await cleanupVantique();
});

/** All JSON-LD script bodies in an HTML document. */
function jsonLdBlocks(html: string): string[] {
  return [...html.matchAll(/<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
}

/** Flattens parsed JSON-LD (arrays and @graph) into a list of typed nodes. */
function ldNodes(html: string): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  const walk = (v: unknown) => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") {
      out.push(v as Record<string, unknown>);
      const g = (v as { "@graph"?: unknown })["@graph"];
      if (g) walk(g);
    }
  };
  for (const body of jsonLdBlocks(html)) walk(JSON.parse(body));
  return out;
}

async function text(request: APIRequestContext, path: string) {
  const r = await request.get(path);
  return { status: r.status(), type: r.headers()["content-type"] ?? "", body: await r.text(), headers: r.headers() };
}

test("robots.txt: private areas disallowed, public areas and llms.txt allowed, sitemap listed", async ({ request }) => {
  const { status, body } = await text(request, "/robots.txt");
  expect(status).toBe(200);
  const lines = body.split(/\r?\n/).map((l) => l.trim());
  const disallow = lines.filter((l) => /^disallow:/i.test(l)).map((l) => l.replace(/^disallow:\s*/i, ""));
  for (const p of ["/admin", "/api/", "/account", "/login"]) expect(disallow).toContain(p);
  for (const p of ["/projects", "/areas", "/builders", "/developers", "/compare", "/llms.txt", "/"]) expect(disallow).not.toContain(p);
  expect(lines).toContain("Allow: /llms.txt");
  expect(body).toMatch(/^Sitemap: https?:\/\/\S+\/sitemap\.xml$/m);
  // Explicit search-engine groups mirror "*"; AI crawlers are allowed (owner decision 12).
  for (const ua of ["Googlebot", "Bingbot", "GPTBot", "ClaudeBot"]) expect(body).toContain(`User-Agent: ${ua}`);
});

test("sitemap.xml lists the project and area indexes and a seeded project with lastmod", async ({ request }) => {
  const { status, body } = await text(request, "/sitemap.xml");
  expect(status).toBe(200);
  expect(body).toMatch(/<loc>https?:\/\/[^<]+\/projects<\/loc>/);
  expect(body).toMatch(/<loc>https?:\/\/[^<]+\/areas<\/loc>/);
  expect(body).not.toMatch(/<loc>[^<]*\/(admin|api|account|login)[^<]*<\/loc>/);
  const entry = new RegExp(`<loc>[^<]+/projects/${SEED.malad.slug}</loc>\\s*<lastmod>[^<]+</lastmod>`);
  expect(body).toMatch(entry);
});

test("llms.txt: 200 text/plain, public surfaces only, indexable", async ({ request }) => {
  const { status, type, body, headers } = await text(request, "/llms.txt");
  expect(status).toBe(200);
  expect(type).toMatch(/^text\/plain/);
  expect(body.startsWith("# Vantique Properties")).toBe(true);
  expect(body).toContain("/projects");
  for (const w of ["admin", "risk", "dossier", "crm"]) expect(body.toLowerCase()).not.toContain(w);
  expect(headers["x-robots-tag"] ?? "").not.toMatch(/noindex/i);
});

test("home page: Organization and WebSite JSON-LD that parse, with a SearchAction", async ({ request }) => {
  const { status, body } = await text(request, "/");
  expect(status).toBe(200);
  const blocks = jsonLdBlocks(body);
  expect(blocks.length).toBeGreaterThan(0);
  for (const b of blocks) {
    expect(b).not.toContain("</");
    expect(() => JSON.parse(b)).not.toThrow();
  }
  const nodes = ldNodes(body);
  const org = nodes.find((n) => n["@type"] === "Organization");
  const site = nodes.find((n) => n["@type"] === "WebSite");
  expect(org?.name).toBe("Vantique Properties");
  expect(site?.potentialAction).toMatchObject({ "@type": "SearchAction", "query-input": "required name=search_term_string" });
});

test("public project page: safe JSON-LD without geo or street address, FAQ and social metadata", async ({ page, request }) => {
  const { status, body } = await text(request, `/projects/${SEED.malad.slug}`);
  expect(status).toBe(200);
  for (const b of jsonLdBlocks(body)) {
    expect(b).not.toContain("</");
    expect(() => JSON.parse(b)).not.toThrow();
  }
  const nodes = ldNodes(body);
  const types = nodes.map((n) => n["@type"]);
  for (const t of ["Residence", "BreadcrumbList", "FAQPage", "WebPage"]) expect(types).toContain(t);
  const ld = jsonLdBlocks(body).join("\n");
  for (const forbidden of ["GeoCoordinates", "\"geo\"", "streetAddress", "postalCode", String(SEED.malad.lat)]) expect(ld).not.toContain(forbidden);
  expect(ld).toContain(SEED.malad.rera);

  await page.goto(`/projects/${SEED.malad.slug}`);
  await expect(page.locator("[data-public-faq]")).toBeVisible();
  await expect(page.locator("[data-public-faq] h3").first()).toContainText(SEED.malad.name);
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href", new RegExp(`/projects/${SEED.malad.slug}$`));
  await expect(page.locator('meta[property="og:url"]')).toHaveAttribute("content", new RegExp(`^https?://.+/projects/${SEED.malad.slug}$`));
  await expect(page.locator('meta[property="og:image"]').first()).toHaveAttribute("content", /^https?:\/\//);
  await expect(page.locator('meta[name="twitter:card"]')).toHaveAttribute("content", "summary_large_image");
});

test("anonymous project page does not download the map bundle", async ({ page }) => {
  const mapRequests: string[] = [];
  page.on("request", (r) => {
    if (/\/api\/projects\/map|maplibre|tiles\.openfreemap|\.pbf(\?|$)/i.test(r.url())) mapRequests.push(r.url());
  });
  await page.goto(`/projects/${SEED.malad.slug}`);
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await page.waitForLoadState("networkidle");
  expect(mapRequests).toEqual([]);
  await expect(page.locator(".maplibregl-canvas")).toHaveCount(0);
});
