// Plan names this JsonLd.test.tsx; vitest.config only collects src/**/*.test.ts, so it is .ts with createElement.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { JsonLd, serializeJsonLd } from "./JsonLd";

const evil = { name: "</script><script>alert(1)</script>", note: "a & b > c <!-- x -->", ls: "line\u2028sep\u2029" };

describe("serializeJsonLd", () => {
  it("never emits a literal '<', '>' or '&'", () => {
    const out = serializeJsonLd(evil);
    expect(out).not.toContain("<");
    expect(out).not.toContain(">");
    expect(out).not.toContain("&");
    expect(out).not.toContain("</");
    expect(out).toContain("\\u003c/script\\u003e");
  });
  it("round-trips through JSON.parse unchanged", () => {
    expect(JSON.parse(serializeJsonLd(evil))).toEqual(evil);
  });
  it("escapes U+2028 and U+2029", () => {
    const out = serializeJsonLd(evil);
    expect(out).not.toMatch(/[\u2028\u2029]/);
    expect(out).toContain("\\u2028");
  });
  it("handles undefined input as null", () => {
    expect(serializeJsonLd(undefined)).toBe("null");
  });
});

describe("<JsonLd>", () => {
  it("renders exactly one script element whose body cannot break out", () => {
    const html = renderToStaticMarkup(createElement(JsonLd, { data: evil }));
    expect(html.startsWith('<script type="application/ld+json">')).toBe(true);
    expect(html.match(/<script/g)).toHaveLength(1);
    expect(html.match(/<\/script>/g)).toHaveLength(1);
    const body = html.slice('<script type="application/ld+json">'.length, -"</script>".length);
    expect(JSON.parse(body)).toEqual(evil);
  });
});
