/**
 * Blog post and career opening validation (pure). Admin forms post strings; these schemas normalise them.
 */
import { z } from "zod";

export const COVER_RIGHTS = ["owned", "licensed", "public_domain", "cc_licence", "permission"] as const;
export type CoverRights = (typeof COVER_RIGHTS)[number];
export const COVER_RIGHTS_LABEL: Record<CoverRights, string> = {
  owned: "Our own photo / artwork",
  licensed: "Licensed (stock or paid licence)",
  public_domain: "Public domain",
  cc_licence: "Creative Commons licence",
  permission: "Used with the owner's written permission",
};

export const EMPLOYMENT_TYPES = ["full_time", "part_time", "contract", "internship"] as const;
export const EMPLOYMENT_LABEL: Record<(typeof EMPLOYMENT_TYPES)[number], string> = {
  full_time: "Full-time", part_time: "Part-time", contract: "Contract", internship: "Internship",
};
export const CAREER_STATUSES = ["draft", "open", "closed"] as const;
export const BLOG_CATEGORIES = ["Buyer guides", "RERA and law", "Money and taxes", "Market data", "Areas", "Company news"] as const;
export const POST_STATUSES = ["draft", "published"] as const;

/** "Thane, carpet area ,thane" → ["Thane", "carpet area"] (at most 8, no repeats). */
export function parseTags(s: string | null | undefined): string[] {
  const seen = new Set<string>();
  return String(s ?? "").split(",").map((t) => t.replace(/\s+/g, " ").trim().replace(/^#/, "")).filter((t) => t && !seen.has(t.toLowerCase()) && seen.add(t.toLowerCase())).slice(0, 8);
}

/** URL slug from a title: lowercase ASCII words joined by "-", max 120 characters. */
export function slugify(s: string): string {
  return s
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 120)
    .replace(/-+$/, "");
}

const trimmed = (max: number, label: string) =>
  z.string().trim().max(max, `${label}: keep it under ${max} characters.`).refine((s) => !/[<>]/.test(s), { message: `${label}: remove the < and > characters.` });

export const blogPostSchema = z
  .object({
    title: trimmed(200, "Title").pipe(z.string().min(3, "Title: at least 3 characters.")),
    slug: z.string().trim().max(120).optional().transform((s) => s ?? ""),
    excerpt: trimmed(400, "Excerpt").optional().transform((s) => s || null),
    // Markdown body: HTML is never rendered (it is shown as text), so < and > are allowed here.
    body: z.string().max(100_000, "Body: keep it under 100,000 characters.").transform((s) => s.replace(/\r\n?/g, "\n").trim()).pipe(z.string().min(20, "Body: write at least a few sentences.")),
    authorName: trimmed(120, "Author").optional().transform((s) => s || null),
    status: z.enum(POST_STATUSES),
    publishedAt: z.string().trim().optional().transform((s, ctx) => {
      if (!s) return null;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(new Date(`${s}T00:00:00Z`).getTime())) {
        ctx.addIssue({ code: "custom", message: "Published date: use yyyy-mm-dd." });
        return null;
      }
      return s;
    }),
    category: z.enum(BLOG_CATEGORIES, { message: "Category: choose one from the list." }).optional().or(z.literal("").transform(() => undefined)),
    tags: trimmed(300, "Tags").optional().transform((s) => parseTags(s).join(", ") || null),
    metaTitle: trimmed(200, "Search title").optional().transform((s) => s || null),
    metaDescription: trimmed(320, "Search description").optional().transform((s) => s || null),
    featured: z.union([z.boolean(), z.string()]).optional().transform((v) => v === true || v === "on" || v === "1"),
    coverAlt: trimmed(250, "Cover description").optional().transform((s) => s || null),
    coverCredit: trimmed(300, "Cover credit").optional().transform((s) => s || null),
    coverRights: z.enum(COVER_RIGHTS).optional().or(z.literal("").transform(() => undefined)),
  })
  .transform((v, ctx) => {
    const slug = slugify(v.slug || v.title);
    if (!slug) ctx.addIssue({ code: "custom", path: ["slug"], message: "Slug: use letters or numbers." });
    return { ...v, slug };
  });
export type BlogPostInput = z.output<typeof blogPostSchema>;

/** A cover image (new upload or kept) requires a rights type, a credit line and a description. */
export function coverProblems(v: { coverAlt: string | null; coverCredit: string | null; coverRights?: CoverRights }, hasCover: boolean): Record<string, string> {
  if (!hasCover) return {};
  const e: Record<string, string> = {};
  if (!v.coverRights) e.coverRights = "Choose the image rights.";
  if (!v.coverCredit) e.coverCredit = "Give the credit line (photographer / source).";
  if (!v.coverAlt) e.coverAlt = "Describe the image for people using screen readers.";
  return e;
}

export const careerSchema = z.object({
  title: trimmed(160, "Title").pipe(z.string().min(3, "Title: at least 3 characters.")),
  location: trimmed(160, "Location").optional().transform((s) => s || null),
  employmentType: z.enum(EMPLOYMENT_TYPES),
  summary: trimmed(400, "Summary").optional().transform((s) => s || null),
  body: z.string().max(50_000, "Description: keep it under 50,000 characters.").optional().transform((s) => s?.replace(/\r\n?/g, "\n").trim() || null),
  status: z.enum(CAREER_STATUSES),
  sortOrder: z.coerce.number().int().min(-1000).max(1000).default(0),
});
export type CareerInput = z.output<typeof careerSchema>;

/** First error message per field. */
export function fieldErrors(issues: { path: PropertyKey[]; message: string }[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const i of issues) out[String(i.path[0] ?? "form")] ??= i.message;
  return out;
}
