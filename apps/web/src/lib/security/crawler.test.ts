import { describe, expect, it, vi } from "vitest";
import { claimedCrawler, crawlerStatus, hostInDomains, resetCrawlerCacheForTests, verifyCrawler, type Resolver } from "./crawler";

const GOOGLE_UA = "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)";

function resolver(ptr: Record<string, string[] | Error>, a: Record<string, string[]>): Resolver {
  return {
    reverse: async (ip) => {
      const v = ptr[ip];
      if (v instanceof Error) throw v;
      if (!v) throw Object.assign(new Error("not found"), { code: "ENOTFOUND" });
      return v;
    },
    forward: async (host) => a[host] ?? [],
  };
}

describe("claimedCrawler", () => {
  it("recognises Googlebot and Bingbot claims only", () => {
    expect(claimedCrawler(GOOGLE_UA)).toBe("googlebot");
    expect(claimedCrawler("Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)")).toBe("bingbot");
    expect(claimedCrawler("Mozilla/5.0 (compatible; GPTBot/1.0)")).toBeNull();
    expect(claimedCrawler(null)).toBeNull();
  });
  it("matches domains on label boundaries", () => {
    expect(hostInDomains("crawl-66-249-66-1.googlebot.com.", ["googlebot.com"])).toBe(true);
    expect(hostInDomains("evilgooglebot.com", ["googlebot.com"])).toBe(false);
    expect(hostInDomains("googlebot.com.evil.net", ["googlebot.com"])).toBe(false);
  });
});

describe("verifyCrawler (DNS mocked)", () => {
  it("passes a real Googlebot: PTR in googlebot.com and forward lookup returns the address", async () => {
    const r = resolver({ "66.249.66.1": ["crawl-66-249-66-1.googlebot.com"] }, { "crawl-66-249-66-1.googlebot.com": ["66.249.66.1"] });
    expect(await verifyCrawler("66.249.66.1", "googlebot", r)).toBe("verified");
  });
  it("fails a fake Googlebot whose PTR is outside Google's domains", async () => {
    const r = resolver({ "203.0.113.7": ["host.evil.example"] }, { "host.evil.example": ["203.0.113.7"] });
    expect(await verifyCrawler("203.0.113.7", "googlebot", r)).toBe("fake");
  });
  it("fails a spoofed PTR whose forward lookup does not return the address", async () => {
    const r = resolver({ "203.0.113.7": ["crawl-1.googlebot.com"] }, { "crawl-1.googlebot.com": ["66.249.66.1"] });
    expect(await verifyCrawler("203.0.113.7", "googlebot", r)).toBe("fake");
  });
  it("fails an address without a PTR record", async () => {
    expect(await verifyCrawler("203.0.113.8", "googlebot", resolver({}, {}))).toBe("fake");
  });
  it("returns unknown (never fake) on a DNS timeout or server failure", async () => {
    const slow: Resolver = { reverse: () => new Promise(() => {}), forward: async () => [] };
    expect(await verifyCrawler("66.249.66.1", "googlebot", slow, 30)).toBe("unknown");
    const servfail = resolver({ "66.249.66.1": Object.assign(new Error("servfail"), { code: "ESERVFAIL" }) }, {});
    expect(await verifyCrawler("66.249.66.1", "googlebot", servfail)).toBe("unknown");
  });
  it("verifies Bingbot against search.msn.com", async () => {
    const r = resolver({ "157.55.39.1": ["msnbot-157-55-39-1.search.msn.com"] }, { "msnbot-157-55-39-1.search.msn.com": ["157.55.39.1"] });
    expect(await verifyCrawler("157.55.39.1", "bingbot", r)).toBe("verified");
  });
});

describe("crawlerStatus cache", () => {
  it("is pending first, then cached, and reports the result once", async () => {
    resetCrawlerCacheForTests();
    const r = resolver({ "66.249.66.2": ["crawl-66-249-66-2.googlebot.com"] }, { "crawl-66-249-66-2.googlebot.com": ["66.249.66.2"] });
    const spy = vi.fn();
    expect(crawlerStatus("66.249.66.2", "googlebot", spy, r)).toBe("pending");
    await vi.waitFor(() => expect(spy).toHaveBeenCalledWith("verified"));
    expect(crawlerStatus("66.249.66.2", "googlebot", spy, r)).toBe("verified");
    expect(spy).toHaveBeenCalledTimes(1);
  });
});
