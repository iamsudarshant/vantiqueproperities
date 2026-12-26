import type { MetadataRoute } from "next";

const BASE = (process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000").replace(/\/$/, "");

/** Private surfaces. `/compare` is NOT disallowed: it carries a noindex meta that crawlers must be able to read. */
const DISALLOW = ["/admin", "/api/", "/account", "/login"];
const ALLOW = ["/", "/llms.txt"];

/**
 * Search crawlers get explicit groups that mirror `*` (a named group replaces `*` for that bot, so each must repeat
 * the rules). AI/answer-engine crawlers are allowed on public pages too (owner decision, GEO/LLMO).
 */
const NAMED_AGENTS = ["Googlebot", "Bingbot", "GPTBot", "ClaudeBot", "PerplexityBot", "Google-Extended", "CCBot"];

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      { userAgent: "*", allow: ALLOW, disallow: DISALLOW },
      ...NAMED_AGENTS.map((userAgent) => ({ userAgent, allow: ALLOW, disallow: DISALLOW })),
    ],
    sitemap: `${BASE}/sitemap.xml`,
    host: BASE,
  };
}
