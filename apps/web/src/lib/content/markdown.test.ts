import { describe, expect, it } from "vitest";
import { markdownToText, parseInline, parseMarkdown, readingMinutes, safeHref } from "./markdown";

describe("markdown sanitising", () => {
  it("never produces HTML: raw tags stay as text", () => {
    const b = parseMarkdown('<script>alert(1)</script>\n\n<img src=x onerror="alert(1)">');
    expect(b).toEqual([
      { type: "paragraph", children: [{ type: "text", text: "<script>alert(1)</script>" }] },
      { type: "paragraph", children: [{ type: "text", text: '<img src=x onerror="alert(1)">' }] },
    ]);
  });
  it("drops dangerous link schemes but keeps the label", () => {
    for (const bad of ["javascript:alert(1)", "JaVaScRiPt:alert(1)", "data:text/html,x", "vbscript:x", "//evil.example", "java\nscript:alert(1)", "/\\evil.example"]) {
      expect(safeHref(bad)).toBeNull();
    }
    expect(parseInline("[click](javascript:alert(1))")).toEqual([{ type: "text", text: "click" }]);
  });
  it("keeps https, mailto and site-relative links", () => {
    expect(safeHref("https://maharera.maharashtra.gov.in/")).toEqual({ href: "https://maharera.maharashtra.gov.in/", external: true });
    expect(safeHref("/faq#coverage")).toEqual({ href: "/faq#coverage", external: false });
    expect(safeHref("mailto:a@b.test")).toEqual({ href: "mailto:a@b.test", external: false });
    expect(parseInline("see [FAQ](/faq)")).toEqual([{ type: "text", text: "see " }, { type: "link", href: "/faq", external: false, children: [{ type: "text", text: "FAQ" }] }]);
  });
  it("parses headings (shifted below the page h1), lists, quotes, rules and code", () => {
    const b = parseMarkdown("# Title\n\n## Sub\n\n- one\n- **two**\n\n1. a\n2. b\n\n> quoted *text*\n\n---\n\n```\n<b>x</b>\n```");
    expect(b.map((x) => x.type)).toEqual(["heading", "heading", "list", "list", "quote", "hr", "code"]);
    expect(b[0]).toMatchObject({ level: 2 });
    expect(b[1]).toMatchObject({ level: 3 });
    expect(b[2]).toMatchObject({ ordered: false, items: [[{ type: "text", text: "one" }], [{ type: "strong", children: [{ type: "text", text: "two" }] }]] });
    expect(b[3]).toMatchObject({ ordered: true });
    expect(b[6]).toEqual({ type: "code", text: "<b>x</b>" });
  });
  it("inline emphasis, code and escapes; snake_case stays literal", () => {
    expect(parseInline("a *b* `c` \\*d\\* snake_case_name")).toEqual([
      { type: "text", text: "a " }, { type: "em", children: [{ type: "text", text: "b" }] }, { type: "text", text: " " },
      { type: "code", text: "c" }, { type: "text", text: " *d* snake_case_name" },
    ]);
  });
  it("plain text and reading time", () => {
    const md = "> **Draft for review.** Check.\n\nEvery project.\n\n## 1. Step";
    expect(markdownToText(md)).toBe("Draft for review. Check. Every project. 1. Step");
    expect(readingMinutes(md)).toBe(1);
  });
  it("is bounded on deeply nested or pathological input", () => {
    expect(() => parseMarkdown("> ".repeat(50) + "x")).not.toThrow();
    expect(() => parseInline("[".repeat(5000) + "x")).not.toThrow();
  });
});
