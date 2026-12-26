import { describe, expect, it } from "vitest";
import { allowAll, disallowAll, isAllowed, parseRobots, productToken } from "./robots";

const UA = "MMR-Property-Map/0.1 (open-data research)";
const allowed = (txt: string, path: string) => isAllowed(parseRobots(txt, UA), path);

describe("productToken", () => {
  it("takes the name before the version, lower-cased", () => {
    expect(productToken(UA)).toBe("mmr-property-map");
  });
});

describe("parseRobots: group selection", () => {
  it("allows everything for an empty file", () => {
    expect(allowed("", "/anything")).toBe(true);
    expect(parseRobots("", UA).matchedAgent).toBe("none");
  });

  it("applies User-agent: * when no group names us", () => {
    const txt = "User-agent: *\nDisallow: /private/\n";
    expect(allowed(txt, "/private/x")).toBe(false);
    expect(allowed(txt, "/projects/a")).toBe(true);
  });

  it("prefers our own group over * (and ignores * rules completely then)", () => {
    const txt = "User-agent: *\nDisallow: /\n\nUser-agent: MMR-Property-Map\nDisallow: /admin\n";
    const p = parseRobots(txt, UA);
    expect(p.matchedAgent).toBe("token");
    expect(isAllowed(p, "/projects/a")).toBe(true);
    expect(isAllowed(p, "/admin/x")).toBe(false);
  });

  it("matches our token case-insensitively and ignores a version suffix", () => {
    const txt = "User-agent: *\nAllow: /\n\nuser-agent: mmr-property-map/9.9\ndisallow: /\n";
    expect(allowed(txt, "/projects")).toBe(false);
  });

  it("does not treat other bots' groups as ours", () => {
    const txt = "User-agent: Googlebot\nDisallow:\n\nUser-agent: *\nDisallow: /\n";
    expect(allowed(txt, "/projects")).toBe(false);
  });

  it("merges several consecutive user-agent lines into one group", () => {
    const txt = "User-agent: Googlebot\nUser-agent: mmr-property-map\nDisallow: /x\n";
    expect(allowed(txt, "/x/1")).toBe(false);
    expect(allowed(txt, "/y")).toBe(true);
  });

  it("merges separate groups for the same agent", () => {
    const txt = "User-agent: *\nDisallow: /a\n\nUser-agent: *\nDisallow: /b\n";
    expect(allowed(txt, "/a1")).toBe(false);
    expect(allowed(txt, "/b1")).toBe(false);
    expect(allowed(txt, "/c")).toBe(true);
  });

  it("ignores rules before any user-agent line", () => {
    expect(allowed("Disallow: /\nUser-agent: *\nDisallow: /x\n", "/y")).toBe(true);
  });

  it("starts a new group when a user-agent line follows rules", () => {
    const txt = "User-agent: *\nDisallow: /a\nUser-agent: other\nDisallow: /b\n";
    expect(allowed(txt, "/b")).toBe(true);
    expect(allowed(txt, "/a")).toBe(false);
  });

  it("handles comments, CRLF, BOM, odd spacing and unknown lines", () => {
    const txt = "﻿# hello\r\nUser-agent : *   # all\r\nHost: example.com\r\nDisallow :   /tmp/  # temp\r\nClean-param: ref\r\n";
    expect(allowed(txt, "/tmp/a")).toBe(false);
    expect(allowed(txt, "/tmpx")).toBe(true);
  });

  it("treats an empty Disallow as allow-all", () => {
    expect(allowed("User-agent: *\nDisallow:\n", "/anything")).toBe(true);
  });

  it("collects Sitemap lines anywhere in the file", () => {
    const p = parseRobots("Sitemap: https://ex.com/s1.xml\nUser-agent: *\nDisallow:\nSitemap: https://ex.com/s2.xml\n", UA);
    expect(p.sitemaps).toEqual(["https://ex.com/s1.xml", "https://ex.com/s2.xml"]);
  });
});

describe("isAllowed: longest match", () => {
  it("lets a longer Allow override a shorter Disallow", () => {
    const txt = "User-agent: *\nDisallow: /projects/\nAllow: /projects/mumbai/\n";
    expect(allowed(txt, "/projects/mumbai/tower-a")).toBe(true);
    expect(allowed(txt, "/projects/pune/x")).toBe(false);
  });

  it("lets a longer Disallow override a shorter Allow", () => {
    const txt = "User-agent: *\nAllow: /p\nDisallow: /projects/private\n";
    expect(allowed(txt, "/projects/private/1")).toBe(false);
    expect(allowed(txt, "/projects/public")).toBe(true);
  });

  it("prefers Allow on an equal-length tie", () => {
    const txt = "User-agent: *\nDisallow: /page\nAllow: /page\n";
    expect(allowed(txt, "/page")).toBe(true);
  });

  it("supports * wildcards", () => {
    const txt = "User-agent: *\nDisallow: /*.pdf\nDisallow: /*?sort=\n";
    expect(allowed(txt, "/files/brochure.pdf")).toBe(false);
    expect(allowed(txt, "/list?sort=price")).toBe(false);
    expect(allowed(txt, "/list?page=2")).toBe(true);
  });

  it("supports the $ end anchor", () => {
    const txt = "User-agent: *\nDisallow: /*.php$\n";
    expect(allowed(txt, "/index.php")).toBe(false);
    expect(allowed(txt, "/index.php?x=1")).toBe(true);
  });

  it("Disallow: / blocks everything but robots.txt itself", () => {
    const txt = "User-agent: *\nDisallow: /\n";
    expect(allowed(txt, "/")).toBe(false);
    expect(allowed(txt, "/projects/x")).toBe(false);
    expect(allowed(txt, "/robots.txt")).toBe(true);
  });

  it("is case-sensitive on paths", () => {
    const txt = "User-agent: *\nDisallow: /Private\n";
    expect(allowed(txt, "/private")).toBe(true);
    expect(allowed(txt, "/Private")).toBe(false);
  });

  it("normalises percent-encoded unreserved characters", () => {
    const txt = "User-agent: *\nDisallow: /%7Euser\n";
    expect(allowed(txt, "/~user/page")).toBe(false);
  });

  it("treats regex metacharacters literally", () => {
    const txt = "User-agent: *\nDisallow: /a.b(c)+\n";
    expect(allowed(txt, "/a.b(c)+/x")).toBe(false);
    expect(allowed(txt, "/aXb(c)+/x")).toBe(true);
  });
});

describe("Crawl-delay", () => {
  it("reads it from the applicable group", () => {
    expect(parseRobots("User-agent: *\nCrawl-delay: 10\nDisallow:\n", UA).crawlDelaySec).toBe(10);
  });
  it("ignores other groups' delay", () => {
    expect(parseRobots("User-agent: bingbot\nCrawl-delay: 30\n\nUser-agent: *\nDisallow:\n", UA).crawlDelaySec).toBeNull();
  });
  it("takes the largest when merged groups disagree; accepts decimals; ignores junk", () => {
    expect(parseRobots("User-agent: *\nCrawl-delay: 2.5\n\nUser-agent: *\nCrawl-delay: 7\nCrawl-delay: soon\n", UA).crawlDelaySec).toBe(7);
  });
  it("uses our group's delay over *", () => {
    expect(parseRobots("User-agent: *\nCrawl-delay: 1\n\nUser-agent: mmr-property-map\nCrawl-delay: 20\n", UA).crawlDelaySec).toBe(20);
  });
});

describe("fixed policies", () => {
  it("disallowAll blocks, allowAll allows", () => {
    expect(isAllowed(disallowAll(), "/x")).toBe(false);
    expect(isAllowed(allowAll(), "/x")).toBe(true);
  });
});
