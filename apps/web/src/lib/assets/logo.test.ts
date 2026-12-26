import { describe, expect, it } from "vitest";
import { compareLogos, extractLogoCandidates, logoTier, pickBestLogo, type DownloadedLogo } from "./logo";

// Synthetic HTML fixtures (no real site content).
const PAGE = "https://www.example-builder.test/";

const HOME = `<!doctype html><html><head>
<link rel="icon" type="image/png" sizes="32x32" href="/favicon-32x32.png">
<link rel="shortcut icon" href="/favicon.ico">
<link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png">
<meta property="og:image" content="https://cdn.example-builder.test/share/hero-banner.jpg">
<script type="application/ld+json">{"@context":"https://schema.org","@type":"Organization","name":"Example Builder","logo":{"@type":"ImageObject","url":"https://cdn.example-builder.test/brand/org-logo.png"}}</script>
<!-- <img src="/old-logo.png" alt="logo"> -->
</head><body>
<header class="site-header"><a href="/"><img src="/assets/img/example-logo.svg" alt="Example Builder logo" class="brand-logo"></a>
<nav><a href="/projects">Projects</a></nav></header>
<main><img src="/img/tower.jpg" alt="Tower elevation"></main>
<footer>
  <img src="/img/partners/hdfc-logo.png" alt="HDFC Bank logo">
  <img src="/img/icons/facebook-logo.svg" alt="facebook">
  <img src="/img/maharera-logo.png" alt="MahaRERA logo">
  <img data-src="/img/footer-logo-white.png" src="data:image/gif;base64,R0lGOD" alt="Example Builder" class="logo footer-logo">
</footer></body></html>`;

describe("extractLogoCandidates", () => {
  const c = extractLogoCandidates(HOME, PAGE);
  const urls = c.map((x) => x.url);

  it("puts the header logo first", () => {
    expect(c[0]).toMatchObject({ url: "https://www.example-builder.test/assets/img/example-logo.svg", source: "header_img" });
  });

  it("finds JSON-LD logo, apple-touch-icon, favicon and og:image", () => {
    expect(urls).toContain("https://cdn.example-builder.test/brand/org-logo.png");
    expect(urls).toContain("https://www.example-builder.test/apple-touch-icon.png");
    expect(urls).toContain("https://www.example-builder.test/favicon-32x32.png");
    expect(urls).toContain("https://cdn.example-builder.test/share/hero-banner.jpg");
    expect(c.find((x) => x.url.endsWith("apple-touch-icon.png"))?.declaredSize).toBe(180);
  });

  it("excludes partner, bank, social, MahaRERA and footer (white variant) logos, .ico and commented-out markup", () => {
    expect(urls.some((u) => /hdfc|facebook|maharera|old-logo|footer-logo/.test(u))).toBe(false);
    expect(urls.some((u) => u.endsWith(".ico"))).toBe(false);
  });

  it("ranks og:image banners last and orders the rest by hint", () => {
    expect(c[c.length - 1].source).toBe("og_image");
    const hints = c.map((x) => x.hint);
    expect([...hints].sort((a, b) => b - a)).toEqual(hints);
  });

  it("reads lazy-loaded logos, uses a div with a header class as the header, and og:image only competes when it says logo", () => {
    const html = `<div id="masthead" class="top-bar"><img src="data:image/gif;base64,R0lGOD" data-src="/wp-content/uploads/brand.png" class="custom-logo" alt="Acme Homes"></div>
      <meta property="og:image" content="/wp-content/uploads/acme-logo-share.png">`;
    const r = extractLogoCandidates(html, "https://acme.test/");
    expect(r[0]).toMatchObject({ url: "https://acme.test/wp-content/uploads/brand.png", source: "header_img" });
    const og = r.find((x) => x.source === "og_image")!;
    expect(og.hint).toBeGreaterThan(30);
  });

  it("returns only conventional favicon (filtered out as .ico) when the page has nothing", () => {
    expect(extractLogoCandidates("<p>hello</p>", "https://acme.test/")).toEqual([]);
  });
});

const dl = (o: Partial<DownloadedLogo>): DownloadedLogo => ({
  url: "u", source: "img", hint: 30, declaredSize: null, note: "", sourceFormat: "png", width: 100, height: 100, hasAlpha: false, ...o,
});

describe("logo ranking", () => {
  it("SVG > PNG ≥ 200 px > others", () => {
    expect(logoTier(dl({ sourceFormat: "svg" }))).toBe(3);
    expect(logoTier(dl({ sourceFormat: "png", width: 240, height: 80 }))).toBe(2);
    expect(logoTier(dl({ sourceFormat: "png", width: 180, height: 180 }))).toBe(1);
    expect(logoTier(dl({ sourceFormat: "jpeg", width: 800, height: 400 }))).toBe(1);
  });

  it("prefers transparent PNGs within the PNG tier, then the hint, then size", () => {
    const opaque = dl({ url: "a", width: 300, height: 100, hasAlpha: false, hint: 60 });
    const transparent = dl({ url: "b", width: 300, height: 100, hasAlpha: true, hint: 20 });
    expect([opaque, transparent].sort(compareLogos)[0].url).toBe("b");
    const small = dl({ url: "c", sourceFormat: "jpeg", width: 150, height: 150, hint: 30 });
    const big = dl({ url: "d", sourceFormat: "jpeg", width: 190, height: 190, hint: 30 });
    expect([small, big].sort(compareLogos)[0].url).toBe("d");
  });

  it("picks the best usable logo and never a tiny icon or a share banner", () => {
    const best = pickBestLogo([
      dl({ url: "fav", source: "icon", sourceFormat: "png", width: 32, height: 32, hint: 100 }),
      dl({ url: "banner", source: "og_image", sourceFormat: "jpeg", width: 1200, height: 630, hint: 5 }),
      dl({ url: "touch", source: "apple_touch_icon", sourceFormat: "png", width: 180, height: 180, hint: 42 }),
      dl({ url: "header", source: "header_img", sourceFormat: "png", width: 260, height: 90, hint: 72 }),
    ]);
    expect(best?.url).toBe("header");
    expect(pickBestLogo([dl({ width: 40, height: 40 })])).toBeNull();
    expect(pickBestLogo([dl({ url: "svg", sourceFormat: "svg", width: 600, height: 200, hint: 10 }), dl({ url: "png", width: 600, height: 200, hint: 90 })])?.url).toBe("svg");
  });
});
