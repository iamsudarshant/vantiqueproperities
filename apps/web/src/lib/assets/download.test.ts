import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { decodeImage, detectFormat, unsafeSvgReason } from "./decode";
import { AssetFetcher, isPortalHost } from "./download";

const SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 100" width="300" height="100"><rect width="120" height="60" x="10" y="20" fill="#0e7c86"/></svg>`;

describe("decodeImage", () => {
  it("keeps PNG/JPEG bytes unchanged and reads dimensions + alpha", async () => {
    const png = await sharp({ create: { width: 320, height: 200, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer();
    const r = await decodeImage(png);
    expect(r.ok && r.image).toMatchObject({ sourceFormat: "png", mime: "image/png", width: 320, height: 200, hasAlpha: true });
    expect(r.ok && r.image.body.equals(png)).toBe(true);
    const jpg = await sharp({ create: { width: 640, height: 480, channels: 3, background: "#888" } }).jpeg().toBuffer();
    const j = await decodeImage(jpg);
    expect(j.ok && j.image).toMatchObject({ sourceFormat: "jpeg", ext: "jpg", width: 640, height: 480 });
  });

  it("rasterises safe SVG to PNG and refuses unsafe SVG", async () => {
    const r = await decodeImage(Buffer.from(`<?xml version="1.0"?>\n${SVG}`));
    expect(r.ok && r.image).toMatchObject({ sourceFormat: "svg", mime: "image/png", width: 600, height: 200 });
    expect(unsafeSvgReason(SVG)).toBeNull();
    expect(unsafeSvgReason(`<svg><script>alert(1)</script></svg>`)).toMatch(/script/);
    expect(unsafeSvgReason(`<svg><image href="https://evil.test/x.png"/></svg>`)).toMatch(/external/);
    expect(unsafeSvgReason(`<svg onload="x()"></svg>`)).toMatch(/event/);
    expect(unsafeSvgReason(`<svg><use xlink:href="#a"/><rect fill="url(#g)"/></svg>`)).toBeNull();
    const bad = await decodeImage(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>`));
    expect(bad.ok).toBe(false);
  });

  it("refuses HTML, ICO and empty bodies", async () => {
    expect((await decodeImage(Buffer.from("<!doctype html><p>404</p>"))).ok).toBe(false);
    expect(detectFormat(Buffer.from([0, 0, 1, 0, 1, 0]))).toBeNull();
    expect((await decodeImage(Buffer.alloc(0))).ok).toBe(false);
  });
});

describe("isPortalHost", () => {
  it("blocks portals and social CDNs, allows builder hosts", () => {
    expect(isPortalHost("https://imagecdn.99acres.com/x.jpg")).toBe(true);
    expect(isPortalHost("https://scontent.fbcdn.net/x.jpg")).toBe(true);
    expect(isPortalHost("https://www.example-builder.test/x.jpg")).toBe(false);
  });
});

describe("AssetFetcher (fake network)", () => {
  function fakeNet(routes: Record<string, { status?: number; type?: string; body: string | Buffer; headers?: Record<string, string> }>) {
    let t = 0;
    const calls: { url: string; at: number; ua: string | null }[] = [];
    const deps = {
      fetchImpl: async (url: string, init?: RequestInit) => {
        calls.push({ url, at: t, ua: new Headers(init?.headers).get("user-agent") });
        const r = routes[url];
        if (!r) return new Response("nf", { status: 404, headers: { "content-type": "text/plain" } });
        const body = typeof r.body === "string" ? r.body : new Uint8Array(r.body);
        return new Response(body, { status: r.status ?? 200, headers: { "content-type": r.type ?? "text/html", ...(r.headers ?? {}) } });
      },
      sleep: async (ms: number) => {
        t += ms;
      },
      now: () => t,
    };
    return { deps, calls };
  }

  it("honours robots.txt for images, follows redirects with a robots check per hop, and throttles every request per host", async () => {
    const png = await sharp({ create: { width: 400, height: 300, channels: 3, background: "#123456" } }).png().toBuffer();
    const { deps, calls } = fakeNet({
      "https://b.test/robots.txt": { type: "text/plain", body: "User-agent: *\nDisallow: /private/\nCrawl-delay: 7" },
      "https://b.test/": { body: "<p>home</p>" },
      "https://b.test/img/a.png": { type: "image/png", body: png },
      "https://b.test/img/old.png": { status: 301, body: "", headers: { location: "/private/a.png" } },
      "https://cdn.test/robots.txt": { type: "text/plain", body: "User-agent: *\nDisallow:" },
      "https://cdn.test/a.png": { type: "image/png", body: png },
    });
    const f = new AssetFetcher(deps);
    expect((await f.getHtml("https://b.test/")).ok).toBe(true);
    const ok = await f.getImage("https://b.test/img/a.png");
    expect(ok.ok && ok.body.equals(png)).toBe(true);
    const blocked = await f.getImage("https://b.test/private/x.png");
    expect(blocked).toMatchObject({ ok: false, robots: true });
    const redirected = await f.getImage("https://b.test/img/old.png");
    expect(redirected).toMatchObject({ ok: false, robots: true });
    expect(calls.some((c) => c.url.includes("/private/"))).toBe(false);
    expect((await f.getImage("https://cdn.test/a.png")).ok).toBe(true);
    // Generic UA everywhere; ≥ 7 s (Crawl-delay) between requests to b.test.
    expect(calls.every((c) => c.ua?.startsWith("MMR-Property-Map/"))).toBe(true);
    const bTimes = calls.filter((c) => c.url.startsWith("https://b.test/")).map((c) => c.at);
    for (let i = 1; i < bTimes.length; i++) expect(bTimes[i] - bTimes[i - 1]).toBeGreaterThanOrEqual(5000);
    const pageTimes = calls.filter((c) => c.url.startsWith("https://b.test/") && !c.url.endsWith("robots.txt")).map((c) => c.at);
    for (let i = 1; i < pageTimes.length; i++) expect(pageTimes[i] - pageTimes[i - 1]).toBeGreaterThanOrEqual(7000);
  });

  it("never requests portal images and treats an unreachable robots.txt as disallow", async () => {
    const { deps, calls } = fakeNet({ "https://down.test/robots.txt": { status: 503, body: "" } });
    const f = new AssetFetcher(deps);
    expect(await f.getImage("https://img.magicbricks.com/a.jpg")).toMatchObject({ ok: false, policy: true });
    expect(calls).toHaveLength(0);
    expect(await f.getImage("https://down.test/a.jpg")).toMatchObject({ ok: false, robots: true });
  });

  it("refuses HTML served as an image and oversized bodies", async () => {
    const { deps } = fakeNet({
      "https://c.test/robots.txt": { status: 404, body: "" },
      "https://c.test/a.jpg": { type: "text/html", body: "<p>login</p>" },
      "https://c.test/big.jpg": { type: "image/jpeg", body: "x", headers: { "content-length": String(50 * 1024 * 1024) } },
    });
    const f = new AssetFetcher(deps);
    expect(await f.getImage("https://c.test/a.jpg")).toMatchObject({ ok: false });
    expect(await f.getImage("https://c.test/big.jpg")).toMatchObject({ ok: false, reason: expect.stringMatching(/larger/) });
  });
});
