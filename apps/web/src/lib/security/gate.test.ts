import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseCidr } from "./ip";
import { categorize, gate, isExemptPath, requestWeight } from "./gate";
import { SlidingWindowLimiter } from "./limiter";
import { resetCrawlerCacheForTests, type Resolver } from "./crawler";
import { resetEventStateForTests } from "./events";
import { resetRiskTrackerForTests } from "./risk";
import { DEFAULT_SETTINGS, parseSettings } from "./settings";

const BROWSER = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const GOOGLEBOT = "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)";
const noDns: Resolver = { reverse: () => new Promise(() => {}), forward: async () => [] };

function req(path: string, ip: string, extra: Record<string, string> = {}, method = "GET", validatedSession = false) {
  return { method, pathname: path, validatedSession, headers: new Headers({ "x-forwarded-for": ip, "user-agent": BROWSER, ...extra }) };
}

function setBlocklist(entries: { id: number; cidr: string; kind: "block" | "allow" }[]) {
  globalThis.__vpBlocklist = {
    entries: entries.map((e) => ({ id: e.id, cidr: parseCidr(e.cidr)!, kind: e.kind, source: "manual" as const, expiresAt: null })),
    loadedAt: Date.now() + 3_600_000, // never stale during the test: no DB reload
    loading: null,
    ok: true,
  };
}

beforeEach(() => {
  delete process.env.TRUSTED_PROXY;
  process.env.RATE_LIMIT_MULTIPLIER = "1";
  setBlocklist([]);
  globalThis.__vpSecuritySettings = { value: DEFAULT_SETTINGS, loadedAt: Date.now() + 3_600_000, loading: null };
  resetRiskTrackerForTests();
  resetCrawlerCacheForTests();
  resetEventStateForTests();
});
afterEach(() => {
  resetEventStateForTests();
  delete process.env.RATE_LIMIT_MULTIPLIER;
});

describe("exemptions (contract C6)", () => {
  it("never gates static files, crawler files or health", () => {
    for (const p of ["/robots.txt", "/sitemap.xml", "/llms.txt", "/_next/static/chunks/a.js", "/_next/image", "/uploads/x.webp", "/brand/logo.svg", "/vendor/maplibre/maplibre-gl-worker.mjs", "/favicon.ico", "/api/health"]) {
      expect(isExemptPath(p), p).toBe(true);
    }
    expect(isExemptPath("/projects")).toBe(false);
    expect(categorize("GET", "/api/projects/map")).toBe("api");
    expect(categorize("POST", "/login")).toBe("post");
    expect(categorize("GET", "/projects")).toBe("page");
  });
  it("passes exempt paths even for a blocked or over-limit address", () => {
    setBlocklist([{ id: 1, cidr: "203.0.113.7", kind: "block" }]);
    const limiter = new SlidingWindowLimiter();
    for (let i = 0; i < 500; i++) expect(gate(req("/robots.txt", "203.0.113.7"), { limiter }).action).toBe("pass");
    expect(gate(req("/_next/static/x.js", "203.0.113.7"), { limiter }).action).toBe("pass");
  });
});

describe("block and allow list", () => {
  it("403s a blocked address and lets an allowlisted one through every limit", () => {
    setBlocklist([{ id: 1, cidr: "203.0.113.0/24", kind: "block" }, { id: 2, cidr: "203.0.113.9", kind: "allow" }]);
    const limiter = new SlidingWindowLimiter();
    expect(gate(req("/projects", "203.0.113.7"), { limiter }).action).toBe("block");
    for (let i = 0; i < 1000; i++) expect(gate(req("/projects", "203.0.113.9"), { limiter }).action).toBe("pass");
  });
});

describe("rate limits", () => {
  it("limits anonymous page views per IP and returns Retry-After", () => {
    const limiter = new SlidingWindowLimiter();
    const settings = parseSettings([{ k: "page_per_min", v: "20" }, { k: "page_burst_10s", v: "1000" }]);
    let limited = 0;
    for (let i = 0; i < 30; i++) {
      const d = gate(req("/projects", "198.51.100.4"), { limiter, settings });
      if (d.action === "limit") {
        limited++;
        expect(d.retryAfterS).toBeGreaterThan(0);
      }
    }
    expect(limited).toBe(10);
    expect(gate(req("/projects", "198.51.100.5"), { limiter, settings }).action).toBe("pass"); // other IP unaffected
  });
  it("weights prefetches at 0.2", () => {
    expect(requestWeight("page", new Headers({ "sec-purpose": "prefetch" }))).toBe(0.2);
    expect(requestWeight("page", new Headers({ "sec-fetch-dest": "empty", "sec-fetch-site": "same-origin" }))).toBe(0.2);
    expect(requestWeight("page", new Headers({ "sec-fetch-dest": "document" }))).toBe(1);
    expect(requestWeight("api", new Headers({ "sec-purpose": "prefetch" }))).toBe(1);
  });
  it("exempts a validated session from page, API and post limits (owner decision 2026-11-24)", () => {
    const limiter = new SlidingWindowLimiter();
    const settings = parseSettings([{ k: "page_per_min", v: "20" }, { k: "page_burst_10s", v: "1000" }, { k: "api_per_min", v: "30" }, { k: "post_per_min", v: "10" }]);
    for (let i = 0; i < 300; i++) {
      expect(gate(req("/admin", "198.51.100.4", {}, "GET", true), { limiter, settings }).action).toBe("pass");
      expect(gate(req("/api/projects", "198.51.100.4", {}, "GET", true), { limiter, settings }).action).toBe("pass");
      expect(gate(req("/admin/leads", "198.51.100.4", {}, "POST", true), { limiter, settings }).action).toBe("pass");
    }
    // The same address without a validated session (e.g. a forged or expired cookie) is limited as anonymous.
    let limited = 0;
    for (let i = 0; i < 30; i++) if (gate(req("/projects", "198.51.100.4"), { limiter, settings }).action === "limit") limited++;
    expect(limited).toBe(10);
  });
  it("signed-in visitors pass an automatic block but not a manual one", () => {
    globalThis.__vpBlocklist = {
      entries: [
        { id: 1, cidr: parseCidr("203.0.113.7")!, kind: "block", source: "auto", expiresAt: Date.now() + 60_000 },
        { id: 2, cidr: parseCidr("203.0.113.8")!, kind: "block", source: "manual", expiresAt: null },
      ],
      loadedAt: Date.now() + 3_600_000,
      loading: null,
      ok: true,
    };
    const limiter = new SlidingWindowLimiter();
    expect(gate(req("/projects", "203.0.113.7"), { limiter }).action).toBe("block");
    expect(gate(req("/projects", "203.0.113.7", {}, "GET", true), { limiter }).action).toBe("pass");
    expect(gate(req("/projects", "203.0.113.8", {}, "GET", true), { limiter }).action).toBe("block");
    // An auto-blocked visitor can still reach the sign-in page (so a real customer on a shared network can sign in).
    expect(gate(req("/login", "203.0.113.7"), { limiter }).action).toBe("pass");
    expect(gate(req("/login", "203.0.113.7", {}, "POST"), { limiter }).action).toBe("pass");
    expect(gate(req("/login", "203.0.113.8"), { limiter }).action).toBe("block");
  });
  it("a spoofed X-Forwarded-For chain cannot choose its bucket", () => {
    const limiter = new SlidingWindowLimiter();
    const settings = parseSettings([{ k: "page_per_min", v: "20" }]);
    let limited = 0;
    for (let i = 0; i < 30; i++) {
      // the attacker rotates the leftmost entry; the last (socket-side) entry stays the same
      if (gate(req("/projects", `10.9.${i}.1, 198.51.100.4`), { limiter, settings }).action === "limit") limited++;
    }
    expect(limited).toBe(10);
  });
});

describe("crawlers", () => {
  it("a Googlebot UA is never 403'd for the claim alone (DNS pending or failing)", () => {
    const limiter = new SlidingWindowLimiter();
    for (let i = 0; i < 20; i++) expect(gate(req("/projects", "127.0.0.1", { "user-agent": GOOGLEBOT }), { limiter, resolver: noDns }).action).toBe("pass");
  });
  it("a verified Googlebot uses the crawler budget instead of the page budget", () => {
    const limiter = new SlidingWindowLimiter();
    const ok: Resolver = { reverse: async () => ["crawl-66-249-66-1.googlebot.com"], forward: async () => ["66.249.66.1"] };
    globalThis.__vpCrawlerCache = new Map([["googlebot|66.249.66.1", { status: "verified", at: Date.now() }]]);
    const settings = parseSettings([{ k: "page_per_min", v: "20" }, { k: "crawler_per_min", v: "600" }]);
    for (let i = 0; i < 300; i++) expect(gate(req("/projects", "66.249.66.1", { "user-agent": GOOGLEBOT }), { limiter, settings, resolver: ok }).action).toBe("pass");
  });
});

describe("fail-open", () => {
  it("passes the request when the limiter throws", () => {
    const broken = { consume: () => { throw new Error("boom"); } } as unknown as SlidingWindowLimiter;
    expect(gate(req("/projects", "198.51.100.4"), { limiter: broken }).action).toBe("pass");
  });
});
