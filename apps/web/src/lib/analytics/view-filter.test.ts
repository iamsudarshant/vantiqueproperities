import { describe, expect, it } from "vitest";
import {
  dailySeries, isBotUserAgent, istMonthStartUtc, isVisitorId, privacyOptOut, signedInMarkerKey, viewExclusion, viewIncrements, visitorHash, visitorKey,
  weeklySeries, windowTotals, type DailyRow, type ViewRequestInfo,
} from "./view-filter";

const CHROME = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";
const ANDROID = "Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
const CUBOT = "Mozilla/5.0 (Linux; Android 12; Cubot X30 Build/SP1A) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36";

describe("isBotUserAgent", () => {
  it("lets ordinary browsers through", () => {
    for (const ua of [CHROME, IPHONE, ANDROID, CUBOT]) expect(isBotUserAgent(ua)).toBe(false);
  });
  it("flags search crawlers (verified or not), AI crawlers, link previews, monitors and automation", () => {
    for (const ua of [
      "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
      "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm) Chrome/116.0 Safari/537.36",
      "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2; +https://openai.com/gptbot)",
      "Mozilla/5.0 (compatible; ClaudeBot/1.0; +claudebot@anthropic.com)",
      "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)",
      "WhatsApp/2.23.20.0 A",
      "Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)",
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/131.0.0.0 Safari/537.36",
      "Mozilla/5.0 (Linux; Android 11; moto g power (2022)) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/109.0 Mobile Safari/537.36 Chrome-Lighthouse",
      "Mozilla/5.0+(compatible; UptimeRobot/2.0; http://www.uptimerobot.com/)",
      "curl/8.4.0",
      "python-requests/2.31.0",
      "Mozilla/5.0",
    ]) expect(isBotUserAgent(ua), ua).toBe(true);
  });
  it("treats a missing or implausibly short User-Agent as a bot", () => {
    expect(isBotUserAgent(null)).toBe(true);
    expect(isBotUserAgent("")).toBe(true);
    expect(isBotUserAgent("x")).toBe(true);
  });
});

describe("viewExclusion", () => {
  const ok: ViewRequestInfo = {
    method: "POST", ua: CHROME, origin: "https://vantique.example", fetchSite: "same-origin", purpose: null, allowedHosts: ["vantique.example"],
  };
  it("accepts a same-origin browser beacon", () => {
    expect(viewExclusion(ok)).toBeNull();
    expect(viewExclusion({ ...ok, fetchSite: null })).toBeNull(); // older browser: Origin alone
    expect(viewExclusion({ ...ok, origin: null })).toBeNull(); // Sec-Fetch-Site alone
    expect(viewExclusion({ ...ok, origin: "https://VANTIQUE.example" })).toBeNull();
  });
  it("rejects other methods", () => {
    expect(viewExclusion({ ...ok, method: "GET" })).toBe("method");
  });
  it("rejects cross-site and header-less requests (CSRF)", () => {
    expect(viewExclusion({ ...ok, fetchSite: "cross-site" })).toBe("cross_site");
    expect(viewExclusion({ ...ok, fetchSite: "same-site" })).toBe("cross_site");
    expect(viewExclusion({ ...ok, origin: "https://evil.example" })).toBe("cross_site");
    expect(viewExclusion({ ...ok, origin: "null" })).toBe("cross_site");
    expect(viewExclusion({ ...ok, origin: null, fetchSite: null })).toBe("cross_site");
  });
  it("rejects prefetch / prerender", () => {
    expect(viewExclusion({ ...ok, purpose: "prefetch" })).toBe("prefetch");
    expect(viewExclusion({ ...ok, purpose: "prefetch;prerender" })).toBe("prefetch");
  });
  it("rejects bots", () => {
    expect(viewExclusion({ ...ok, ua: "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)" })).toBe("bot");
    expect(viewExclusion({ ...ok, ua: null })).toBe("bot");
  });
});

describe("visitor id and hash", () => {
  it("accepts only 22-character base64url ids", () => {
    expect(isVisitorId("AbCdEfGhIjKlMnOpQrSt_-")).toBe(true);
    expect(isVisitorId("short")).toBe(false);
    expect(isVisitorId("AbCdEfGhIjKlMnOpQrSt_=")).toBe(false);
    expect(isVisitorId(undefined)).toBe(false);
  });
  it("is 16 bytes, stable within a day, and different across days, visitors and secrets", () => {
    const a = visitorHash("s", "2026-11-24", "c:abc");
    expect(a.length).toBe(16);
    expect(visitorHash("s", "2026-11-24", "c:abc").equals(a)).toBe(true);
    expect(visitorHash("s", "2026-11-25", "c:abc").equals(a)).toBe(false);
    expect(visitorHash("s", "2026-11-24", "c:abd").equals(a)).toBe(false);
    expect(visitorHash("t", "2026-11-24", "c:abc").equals(a)).toBe(false);
  });
});

describe("visitorKey", () => {
  const VID = "AbCdEfGhIjKlMnOpQrSt_-";
  it("prefers the browser cookie, signed in or not (it survives sign-in)", () => {
    expect(visitorKey(VID, null)).toBe(`c:${VID}`);
    expect(visitorKey(VID, 42)).toBe(`c:${VID}`);
  });
  it("falls back to the user id without a (valid) cookie, else nothing", () => {
    expect(visitorKey(undefined, 42)).toBe("u:42");
    expect(visitorKey("tampered", 42)).toBe("u:42");
    expect(visitorKey(null, null)).toBeNull();
    expect(visitorKey("tampered", undefined)).toBeNull();
    expect(visitorKey(null, 0)).toBeNull();
  });
  it("keeps the signed-in marker distinct from the key", () => {
    expect(signedInMarkerKey(`c:${VID}`)).not.toBe(`c:${VID}`);
    expect(visitorHash("s", "2026-11-24", signedInMarkerKey("u:1")).equals(visitorHash("s", "2026-11-24", "u:1"))).toBe(false);
  });
});

describe("viewIncrements", () => {
  it("anonymous: unique only for a new key, never signed in", () => {
    expect(viewIncrements({ keyNew: true, signedIn: false })).toEqual({ unique: 1, signedIn: 0 });
    expect(viewIncrements({ keyNew: false, signedIn: false })).toEqual({ unique: 0, signedIn: 0 });
  });
  it("first visit signed in: unique and signed in", () => {
    expect(viewIncrements({ keyNew: true, signedIn: true, userNew: true, markerNew: true })).toEqual({ unique: 1, signedIn: 1 });
  });
  it("browsed anonymously, then signed in (same cookie): signed in without a second unique", () => {
    expect(viewIncrements({ keyNew: false, signedIn: true, userNew: true, markerNew: true })).toEqual({ unique: 0, signedIn: 1 });
  });
  it("repeat signed-in view: nothing", () => {
    expect(viewIncrements({ keyNew: false, signedIn: true, userNew: false, markerNew: false })).toEqual({ unique: 0, signedIn: 0 });
  });
  it("cookie-less first beacon then the new cookie (or a second device): one visitor", () => {
    expect(viewIncrements({ keyNew: true, signedIn: true, userNew: false, markerNew: true })).toEqual({ unique: 0, signedIn: 0 });
  });
  it("a second account in a browser already counted signed in: no extra signed-in visitor", () => {
    expect(viewIncrements({ keyNew: false, signedIn: true, userNew: true, markerNew: false })).toEqual({ unique: 0, signedIn: 0 });
  });
  it("never adds signed-in without the key having been unique (signedIn <= unique over any sequence)", () => {
    // Exhaustive: signedIn=1 requires userNew && markerNew; markerNew means the first signed-in view of this key, and
    // a key's first view (anonymous, or signed in with userNew) is the one that added unique.
    for (const keyNew of [true, false]) for (const userNew of [true, false]) for (const markerNew of [true, false]) {
      const r = viewIncrements({ keyNew, signedIn: true, userNew, markerNew });
      if (keyNew && r.signedIn) expect(r.unique).toBe(1);
    }
  });
});

describe("privacyOptOut", () => {
  it("honours DNT: 1, Sec-GPC: 1 and the page's own signal", () => {
    expect(privacyOptOut({ dnt: "1", gpc: null })).toBe(true);
    expect(privacyOptOut({ dnt: null, gpc: "1" })).toBe(true);
    expect(privacyOptOut({ dnt: null, gpc: " 1 " })).toBe(true);
    expect(privacyOptOut({ dnt: null, gpc: null, client: "1" })).toBe(true);
  });
  it("ignores absent or other values", () => {
    expect(privacyOptOut({ dnt: null, gpc: null })).toBe(false);
    expect(privacyOptOut({ dnt: "0", gpc: "0", client: "0" })).toBe(false);
    expect(privacyOptOut({ dnt: "unspecified", gpc: "", client: undefined })).toBe(false);
  });
});

describe("aggregation", () => {
  const rows: DailyRow[] = [
    { day: "2026-11-24", views: 5, unique_visitors: 3, signed_in_visitors: 1 },
    { day: "2026-11-20", views: 2, unique_visitors: 2, signed_in_visitors: 0 },
    { day: "2026-11-01", views: 10, unique_visitors: 4, signed_in_visitors: 2 },
    { day: "2026-08-01", views: 100, unique_visitors: 50, signed_in_visitors: 5 }, // outside 90 days
  ];
  it("zero-fills a daily series ending today, oldest first", () => {
    const s = dailySeries(rows, "2026-11-24", 7);
    expect(s.map((p) => p.day)).toEqual(["2026-11-18", "2026-11-19", "2026-11-20", "2026-11-21", "2026-11-22", "2026-11-23", "2026-11-24"]);
    expect(s.map((p) => p.views)).toEqual([0, 0, 2, 0, 0, 0, 5]);
    expect(s[6]).toEqual({ day: "2026-11-24", views: 5, unique: 3, signedIn: 1 });
  });
  it("crosses month and year boundaries", () => {
    expect(dailySeries([], "2026-01-01", 3).map((p) => p.day)).toEqual(["2025-12-30", "2025-12-31", "2026-01-01"]);
  });
  it("sums 7 / 30 / 90-day windows", () => {
    const t = windowTotals(rows, "2026-11-24");
    expect(t[7]).toEqual({ views: 7, unique: 5, signedIn: 1 });
    expect(t[30]).toEqual({ views: 17, unique: 9, signedIn: 3 });
    expect(t[90]).toEqual({ views: 17, unique: 9, signedIn: 3 });
  });
  it("groups into 7-day buckets ending on the last day", () => {
    const w = weeklySeries(dailySeries(rows, "2026-11-24", 14));
    expect(w).toHaveLength(2);
    expect(w[1]).toMatchObject({ from: "2026-11-18", day: "2026-11-24", views: 7, unique: 5 });
    expect(w[0]).toMatchObject({ from: "2026-11-11", day: "2026-11-17", views: 0 });
    const partial = weeklySeries(dailySeries(rows, "2026-11-24", 10));
    expect(partial.map((b) => [b.from, b.day])).toEqual([["2026-11-15", "2026-11-17"], ["2026-11-18", "2026-11-24"]]);
    expect(weeklySeries(dailySeries(rows, "2026-11-24", 91))).toHaveLength(13);
  });
});

describe("istMonthStartUtc", () => {
  it("is 00:00 IST on the 1st (18:30 UTC the day before)", () => {
    expect(istMonthStartUtc(new Date("2026-11-24T10:00:00Z"))).toBe("2026-10-31 18:30:00");
    // 30 Nov 20:00 UTC is already 1 Dec in India.
    expect(istMonthStartUtc(new Date("2026-11-30T20:00:00Z"))).toBe("2026-11-30 18:30:00");
    expect(istMonthStartUtc(new Date("2026-01-01T00:00:00Z"))).toBe("2025-12-31 18:30:00");
  });
});
