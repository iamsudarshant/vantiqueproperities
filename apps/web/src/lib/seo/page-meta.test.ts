import { describe, expect, it } from "vitest";
import { pageMeta } from "./page-meta";

describe("pageMeta", () => {
  it("fills openGraph and twitter from title, description and canonical", () => {
    const m = pageMeta({ title: "About us", description: "Who we are.", alternates: { canonical: "/about" } });
    expect(m.title).toBe("About us");
    expect(m.openGraph).toMatchObject({ siteName: "Vantique Properties", locale: "en_IN", type: "website", title: "About us · Vantique Properties", description: "Who we are.", url: "/about" });
    expect((m.openGraph as { images: { url: string }[] }).images[0].url).toBe("/brand/vantique-logo-full.png");
    expect(m.twitter).toMatchObject({ card: "summary_large_image", title: "About us · Vantique Properties", description: "Who we are.", images: ["/brand/vantique-logo-full.png"] });
  });

  it("keeps what the page gave explicitly", () => {
    const m = pageMeta({
      title: "Post", description: "d", alternates: { canonical: "/blog/x" },
      openGraph: { type: "article", title: "Post title", images: [{ url: "/uploads/c.jpg", alt: "c" }] },
    });
    expect(m.openGraph).toMatchObject({ type: "article", title: "Post title", url: "/blog/x", siteName: "Vantique Properties" });
    expect(m.twitter).toMatchObject({ title: "Post title", images: ["/uploads/c.jpg"] });
  });

  it("uses an absolute title as is", () => {
    const m = pageMeta({ title: { absolute: "Home | Vantique" } });
    expect(m.openGraph).toMatchObject({ title: "Home | Vantique" });
  });

  it("leaves robots and other fields untouched", () => {
    const m = pageMeta({ title: "Filtered", robots: { index: false, follow: true } });
    expect(m.robots).toEqual({ index: false, follow: true });
    expect(m.openGraph).not.toHaveProperty("url");
  });
});
