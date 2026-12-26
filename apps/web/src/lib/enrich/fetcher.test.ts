import { describe, expect, it } from "vitest";
import { canonicalUrl, crawlSite, extractLinks, HostThrottle, looksLikeProjectPath, MIN_HOST_DELAY_MS, PoliteFetcher, sameSite, USER_AGENT } from "./fetcher";

/** Fake network + clock: records every request and the virtual time it was made at. */
function fakeNet(routes: Record<string, { status?: number; type?: string; body?: string; headers?: Record<string, string> } | (() => never)>) {
  let t = 1_000_000;
  const calls: { url: string; at: number; ua: string | null }[] = [];
  const fetchImpl = async (url: string, init?: RequestInit) => {
    calls.push({ url, at: t, ua: new Headers(init?.headers).get("user-agent") });
    const r = routes[url];
    if (typeof r === "function") return r();
    if (!r) return new Response("not found", { status: 404, headers: { "content-type": "text/html" } });
    return new Response(r.body ?? "", { status: r.status ?? 200, headers: { "content-type": r.type ?? "text/html; charset=utf-8", ...(r.headers ?? {}) } });
  };
  return { calls, deps: { fetchImpl, sleep: async (ms: number) => { t += ms; }, now: () => t } };
}

describe("url helpers", () => {
  it("sameSite ignores www. and case", () => {
    expect(sameSite("https://www.Dev.com/a", "https://dev.com/b")).toBe(true);
    expect(sameSite("https://dev.com", "https://evil.com")).toBe(false);
    expect(sameSite("https://sub.dev.com", "https://dev.com")).toBe(false);
  });
  it("canonicalUrl drops fragments and queries, rejects non-http", () => {
    expect(canonicalUrl("/projects/a?utm=1#x", "https://dev.com/")).toBe("https://dev.com/projects/a");
    expect(canonicalUrl("javascript:alert(1)")).toBeNull();
    expect(canonicalUrl("ftp://dev.com/x")).toBeNull();
  });
  it("looksLikeProjectPath keeps project pages only", () => {
    expect(looksLikeProjectPath("/projects/skyline-towers")).toBe(true);
    expect(looksLikeProjectPath("/residential/thane/skyline")).toBe(true);
    expect(looksLikeProjectPath("/blog/projects-in-thane")).toBe(false);
    expect(looksLikeProjectPath("/careers")).toBe(false);
    expect(looksLikeProjectPath("/projects/brochure.pdf")).toBe(false);
    expect(looksLikeProjectPath("/")).toBe(false);
    expect(looksLikeProjectPath("/about-us")).toBe(false);
  });
  it("extractLinks keeps same-site http links only", () => {
    const html = `<a href="/projects/a">A</a><a href='https://www.dev.com/projects/b#top'>B</a><a href=https://other.com/projects/c>C</a>
      <a href="mailto:x@dev.com">m</a><a href="tel:+91">t</a><a href="#x">h</a>`;
    expect(extractLinks(html, "https://dev.com/")).toEqual(["https://dev.com/projects/a", "https://www.dev.com/projects/b"]);
  });
});

describe("HostThrottle", () => {
  it("spaces requests to one host and not across hosts", async () => {
    let t = 0;
    const th = new HostThrottle({ sleep: async (ms) => { t += ms; }, now: () => t });
    await th.wait("a", 5000);
    await th.wait("a", 5000);
    expect(t).toBe(5000);
    await th.wait("b", 5000);
    expect(t).toBe(5000);
  });
});

describe("PoliteFetcher", () => {
  it("sends the generic User-Agent and waits ≥ 5 s between requests to a host", async () => {
    const net = fakeNet({ "https://dev.com/robots.txt": { type: "text/plain", body: "User-agent: *\nDisallow:\n" }, "https://dev.com/projects/a": { body: "<p>a</p>" } });
    const f = new PoliteFetcher(net.deps);
    expect((await f.get("https://dev.com/projects/a")).ok).toBe(true);
    expect(net.calls.map((c) => c.url)).toEqual(["https://dev.com/robots.txt", "https://dev.com/projects/a"]);
    expect(net.calls[1].at - net.calls[0].at).toBeGreaterThanOrEqual(MIN_HOST_DELAY_MS);
    expect(net.calls.every((c) => c.ua === USER_AGENT)).toBe(true);
  });

  it("honours a longer Crawl-delay", async () => {
    const net = fakeNet({ "https://dev.com/robots.txt": { type: "text/plain", body: "User-agent: *\nCrawl-delay: 12\n" }, "https://dev.com/projects/a": { body: "x" } });
    await new PoliteFetcher(net.deps).get("https://dev.com/projects/a");
    expect(net.calls[1].at - net.calls[0].at).toBe(12_000);
  });

  it("skips sites asking for an excessive Crawl-delay", async () => {
    const net = fakeNet({ "https://dev.com/robots.txt": { type: "text/plain", body: "User-agent: *\nCrawl-delay: 3600\n" } });
    const r = await new PoliteFetcher(net.deps).checkRobots("https://dev.com/");
    expect(r.allowed).toBe(false);
  });

  it("does not fetch disallowed pages", async () => {
    const net = fakeNet({ "https://dev.com/robots.txt": { type: "text/plain", body: "User-agent: *\nDisallow: /projects/\n" } });
    const r = await new PoliteFetcher(net.deps).get("https://dev.com/projects/a");
    expect(r).toMatchObject({ ok: false });
    expect(net.calls).toHaveLength(1);
  });

  it("treats a 404 robots.txt as allow-all, and 403/5xx/network errors as disallow-all", async () => {
    expect((await new PoliteFetcher(fakeNet({}).deps).checkRobots("https://dev.com/")).allowed).toBe(true);
    for (const status of [403, 401, 429, 503]) {
      const net = fakeNet({ "https://dev.com/robots.txt": { status, body: "no" } });
      expect((await new PoliteFetcher(net.deps).checkRobots("https://dev.com/")).allowed).toBe(false);
    }
    const net = fakeNet({ "https://dev.com/robots.txt": () => { throw new Error("ECONNRESET"); } });
    const r = await new PoliteFetcher(net.deps).checkRobots("https://dev.com/");
    expect(r.allowed).toBe(false);
    expect(r.note).toMatch(/unreachable/);
  });

  it("rejects non-HTML and oversized responses", async () => {
    const robots = { type: "text/plain", body: "User-agent: *\nDisallow:\n" };
    const net = fakeNet({
      "https://dev.com/robots.txt": robots,
      "https://dev.com/projects/pdf": { type: "application/pdf", body: "%PDF" },
      "https://dev.com/projects/big": { body: "x".repeat(2000) },
    });
    const f = new PoliteFetcher(net.deps, { maxBytes: 1000 });
    expect(await f.get("https://dev.com/projects/pdf")).toMatchObject({ ok: false, reason: expect.stringMatching(/not HTML/) });
    expect(await f.get("https://dev.com/projects/big")).toMatchObject({ ok: false, reason: expect.stringMatching(/larger than/) });
  });

  it("follows same-site redirects only, re-checking robots.txt", async () => {
    const net = fakeNet({
      "https://dev.com/robots.txt": { type: "text/plain", body: "User-agent: *\nDisallow: /secret\n" },
      "https://dev.com/projects/old": { status: 301, headers: { location: "/projects/new" } },
      "https://dev.com/projects/new": { body: "ok" },
      "https://dev.com/projects/away": { status: 302, headers: { location: "https://portal.com/x" } },
      "https://dev.com/projects/hidden": { status: 302, headers: { location: "/secret/x" } },
    });
    const f = new PoliteFetcher(net.deps);
    expect(await f.get("https://dev.com/projects/old")).toMatchObject({ ok: true, finalUrl: "https://dev.com/projects/new" });
    expect(await f.get("https://dev.com/projects/away")).toMatchObject({ ok: false });
    expect(await f.get("https://dev.com/projects/hidden")).toMatchObject({ ok: false, reason: expect.stringMatching(/robots/) });
    expect(net.calls.map((c) => c.url)).not.toContain("https://portal.com/x");
    expect(net.calls.map((c) => c.url)).not.toContain("https://dev.com/secret/x");
  });
});

describe("crawlSite", () => {
  it("stays on site, only follows project-looking paths, respects robots and the page cap", async () => {
    const page = (links: string[]) => ({ body: links.map((l) => `<a href="${l}">x</a>`).join("") });
    const net = fakeNet({
      "https://dev.com/robots.txt": { type: "text/plain", body: "User-agent: *\nDisallow: /projects/private\nSitemap: https://dev.com/sitemap.xml\n" },
      "https://dev.com/sitemap.xml": { type: "application/xml", body: "<urlset><url><loc>https://dev.com/projects/seeded</loc></url><url><loc>https://dev.com/blog/x</loc></url></urlset>" },
      "https://dev.com/": page(["/projects/a", "/projects/private/x", "/careers", "https://other.com/projects/z", "/projects/a"]),
      "https://dev.com/projects/a": page(["/projects/b", "/projects/c", "/projects/d"]),
      "https://dev.com/projects/seeded": page([]),
      "https://dev.com/projects/b": page([]),
      "https://dev.com/projects/c": page([]),
    });
    const seen: string[] = [];
    const r = await crawlSite("https://dev.com/", (p) => { seen.push(p.url); }, { maxPages: 4 }, net.deps);
    expect(seen).toEqual(["https://dev.com/", "https://dev.com/projects/seeded", "https://dev.com/projects/a", "https://dev.com/projects/b"]);
    expect(r.stoppedBy).toBe("max_pages");
    const urls = net.calls.map((c) => c.url);
    expect(urls.some((u) => u.includes("other.com") || u.includes("/careers") || u.includes("/private") || u.includes("/blog"))).toBe(false);
    // Every request to the host is ≥ 5 s after the previous one.
    for (let i = 1; i < net.calls.length; i++) expect(net.calls[i].at - net.calls[i - 1].at).toBeGreaterThanOrEqual(MIN_HOST_DELAY_MS);
  });

  it("never exceeds 30 pages even if asked to", async () => {
    const routes: Record<string, { body: string; type?: string }> = { "https://dev.com/robots.txt": { type: "text/plain", body: "" } };
    routes["https://dev.com/"] = { body: Array.from({ length: 50 }, (_, i) => `<a href="/projects/p${i}">x</a>`).join("") };
    for (let i = 0; i < 50; i++) routes[`https://dev.com/projects/p${i}`] = { body: "x" };
    const net = fakeNet(routes);
    const r = await crawlSite("https://dev.com/", () => {}, { maxPages: 100, useSitemaps: false }, net.deps);
    expect(r.pagesFetched).toBe(30);
  });

  it("stops at the robots check when the start page is disallowed", async () => {
    const net = fakeNet({ "https://dev.com/robots.txt": { type: "text/plain", body: "User-agent: *\nDisallow: /\n" } });
    const r = await crawlSite("https://dev.com/", () => {}, {}, net.deps);
    expect(r).toMatchObject({ stoppedBy: "robots", pagesFetched: 0 });
    expect(net.calls).toHaveLength(1);
  });

  it("stops when the time budget runs out", async () => {
    const routes: Record<string, { body: string; type?: string }> = { "https://dev.com/robots.txt": { type: "text/plain", body: "" } };
    routes["https://dev.com/"] = { body: Array.from({ length: 10 }, (_, i) => `<a href="/projects/p${i}">x</a>`).join("") };
    for (let i = 0; i < 10; i++) routes[`https://dev.com/projects/p${i}`] = { body: "x" };
    const net = fakeNet(routes);
    const r = await crawlSite("https://dev.com/", () => {}, { timeBudgetMs: 16_000, useSitemaps: false }, net.deps);
    expect(r.stoppedBy).toBe("time_budget");
    expect(r.pagesFetched).toBeLessThanOrEqual(4);
  });
});
