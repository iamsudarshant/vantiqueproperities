import { describe, expect, it } from "vitest";
import { blogPostSchema, careerSchema, coverProblems, slugify } from "./content-schema";

const body = "A body that is long enough to pass.";

describe("content schemas", () => {
  it("slugify", () => {
    expect(slugify("How to check a MahaRERA registration?")).toBe("how-to-check-a-maharera-registration");
    expect(slugify("  Café & Co. — 2026 ")).toBe("cafe-and-co-2026");
    expect(slugify("<<<>>>")).toBe("");
  });
  it("blog post: slug from title, short body rejected, date format, no tags in title", () => {
    const ok = blogPostSchema.safeParse({ title: "Hello world", body, status: "draft" });
    expect(ok.success && ok.data.slug).toBe("hello-world");
    expect(blogPostSchema.safeParse({ title: "Hi there", body: "short", status: "draft" }).success).toBe(false);
    expect(blogPostSchema.safeParse({ title: "Hi there", body, status: "published", publishedAt: "18-11-2026" }).success).toBe(false);
    expect(blogPostSchema.safeParse({ title: "<b>x</b> title", body, status: "draft" }).success).toBe(false);
  });
  it("cover image requires rights, credit and alt", () => {
    expect(Object.keys(coverProblems({ coverAlt: null, coverCredit: null }, true)).sort()).toEqual(["coverAlt", "coverCredit", "coverRights"]);
    expect(coverProblems({ coverAlt: "x", coverCredit: "y", coverRights: "owned" }, true)).toEqual({});
    expect(coverProblems({ coverAlt: null, coverCredit: null }, false)).toEqual({});
  });
  it("career", () => {
    expect(careerSchema.safeParse({ title: "Research analyst", employmentType: "full_time", status: "open", sortOrder: "2" }).success).toBe(true);
    expect(careerSchema.safeParse({ title: "Analyst", employmentType: "gig", status: "open" }).success).toBe(false);
  });
});
