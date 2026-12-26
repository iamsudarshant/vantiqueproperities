import { describe, expect, it } from "vitest";
import {
  CLIENT_IP_HEADER, clientIpFromHeaders, CLOUDFLARE_RANGES, ipInCidr, ipPrefix, isDirectOrigin, isLoopback, normalizeIp, parseCidr,
  parseTrustedProxy, resolveClientIp, signClientIp, trustedProxies, trustedProxyWarnings, verifySignedClientIp,
  autoBlockTrustProblem, ipKey, ipNetwork,
} from "./ip";

const H = (o: Record<string, string>) => new Headers(o);

describe("normalizeIp", () => {
  it("accepts IPv4/IPv6 and strips ports, brackets, zone ids and v4-mapped prefixes", () => {
    expect(normalizeIp("203.0.113.7")).toBe("203.0.113.7");
    expect(normalizeIp("203.0.113.7:51234")).toBe("203.0.113.7");
    expect(normalizeIp("[2001:DB8::1]:443")).toBe("2001:db8::1");
    expect(normalizeIp("::ffff:127.0.0.1")).toBe("127.0.0.1");
    expect(normalizeIp("fe80::1%eth0")).toBe("fe80::1");
  });
  it("rejects garbage", () => {
    for (const bad of ["", "unknown", "1.2.3", "999.1.1.1", "<script>", "1.2.3.4, 5.6.7.8", null, undefined]) expect(normalizeIp(bad)).toBeNull();
  });
});

describe("CIDR matching", () => {
  it("matches IPv4 and IPv6 ranges and masks host bits", () => {
    expect(ipInCidr("203.0.113.200", "203.0.113.0/24")).toBe(true);
    expect(ipInCidr("203.0.114.1", "203.0.113.0/24")).toBe(false);
    expect(parseCidr("203.0.113.77/24")?.text).toBe("203.0.113.77/24");
    expect(ipInCidr("2001:db8:abcd:1::5", "2001:db8:abcd::/48")).toBe(true);
    expect(ipInCidr("2001:db9::1", "2001:db8::/32")).toBe(false);
    expect(ipInCidr("10.0.0.1", "::/0")).toBe(false); // family mismatch
    expect(ipInCidr("1.2.3.4", "0.0.0.0/0")).toBe(true);
  });
  it("rejects invalid CIDRs", () => {
    for (const bad of ["1.2.3.4/33", "1.2.3.4/x", "::1/129", "1.2.3.4/8/1", "nope/8"]) expect(parseCidr(bad)).toBeNull();
  });
  it("recognises loopback and builds privacy prefixes", () => {
    expect(isLoopback("127.0.0.1")).toBe(true);
    expect(isLoopback("::1")).toBe(true);
    expect(isLoopback("::ffff:127.0.0.1")).toBe(true);
    expect(isLoopback("10.0.0.1")).toBe(false);
    expect(ipPrefix("203.0.113.7")).toBe("203.0.113.0/24");
    expect(ipPrefix("2001:db8:abcd:12::1")).toBe("2001:db8:abcd::/48");
  });
});

describe("resolveClientIp", () => {
  it("without TRUSTED_PROXY ignores the client-written left part of an XFF chain", () => {
    const r = resolveClientIp(H({ "x-forwarded-for": "6.6.6.6, 203.0.113.7" }), []);
    expect(r.ip).toBe("203.0.113.7");
    expect(r.ip).not.toBe("6.6.6.6");
    expect(r.spoofSuspect).toBe(true);
  });
  it("without TRUSTED_PROXY uses the single XFF value Next.js writes from the socket", () => {
    expect(resolveClientIp(H({ "x-forwarded-for": "::1" }), [])).toEqual({ ip: "::1", source: "xff-direct", spoofSuspect: false });
  });
  it("without TRUSTED_PROXY never uses X-Real-IP", () => {
    expect(resolveClientIp(H({ "x-real-ip": "6.6.6.6" }), []).ip).toBe("unknown");
  });
  it("with TRUSTED_PROXY uses the rightmost untrusted entry", () => {
    const trusted = trustedProxies("127.0.0.1, 10.0.0.0/8");
    const r = resolveClientIp(H({ "x-forwarded-for": "6.6.6.6, 198.51.100.4, 10.1.2.3, 127.0.0.1" }), trusted);
    expect(r).toEqual({ ip: "198.51.100.4", source: "xff-trusted", spoofSuspect: false });
  });
  it("with TRUSTED_PROXY falls back to X-Real-IP only when XFF is absent", () => {
    const trusted = trustedProxies("127.0.0.1");
    expect(resolveClientIp(H({ "x-real-ip": "198.51.100.9" }), trusted).ip).toBe("198.51.100.9");
  });
  it("with TRUSTED_PROXY refuses garbage between hops", () => {
    const trusted = trustedProxies("127.0.0.1");
    expect(resolveClientIp(H({ "x-forwarded-for": "198.51.100.4, evil, 127.0.0.1" }), trusted).ip).toBe("unknown");
  });
});

describe("proxy-signed client IP header", () => {
  it("round-trips and rejects forgeries", () => {
    const v = signClientIp("198.51.100.4");
    expect(verifySignedClientIp(v)).toBe("198.51.100.4");
    expect(verifySignedClientIp("6.6.6.6")).toBeNull();
    expect(verifySignedClientIp(v.replace("198.51.100.4", "6.6.6.6"))).toBeNull();
    expect(verifySignedClientIp(`${v}x`)).toBeNull();
  });
  it("clientIpFromHeaders prefers the signed header and ignores a forged one", () => {
    expect(clientIpFromHeaders(H({ [CLIENT_IP_HEADER]: signClientIp("198.51.100.4"), "x-forwarded-for": "6.6.6.6" }))).toBe("198.51.100.4");
    const prev = process.env.TRUSTED_PROXY;
    delete process.env.TRUSTED_PROXY;
    try {
      expect(clientIpFromHeaders(H({ [CLIENT_IP_HEADER]: "6.6.6.6~forged", "x-forwarded-for": "6.6.6.6, 203.0.113.7" }))).toBe("203.0.113.7");
    } finally {
      if (prev !== undefined) process.env.TRUSTED_PROXY = prev;
    }
  });
});

describe("TRUSTED_PROXY presets and parsing", () => {
  it("parses IPs, CIDRs and named presets; reports invalid entries", () => {
    const cfg = parseTrustedProxy("loopback, 10.0.0.0/8 cloudflare,nonsense");
    expect(cfg.presets).toEqual(["loopback", "cloudflare"]);
    expect(cfg.cloudflare).toBe(true);
    expect(cfg.vercel).toBe(false);
    expect(cfg.invalid).toEqual(["nonsense"]);
    expect(cfg.list.some((c) => c.text === "10.0.0.0/8")).toBe(true);
    expect(cfg.list.some((c) => c.text === "::1")).toBe(true);
    expect(cfg.list.length).toBe(2 + 1 + CLOUDFLARE_RANGES.length);
    expect(parseTrustedProxy("VERCEL").vercel).toBe(true);
    expect(parseTrustedProxy("constructor").invalid).toEqual(["constructor"]); // no prototype lookups
  });
  it("treats an unset value as direct origin, except on Vercel", () => {
    expect(isDirectOrigin(parseTrustedProxy(undefined))).toBe(true);
    expect(isDirectOrigin(parseTrustedProxy("", true))).toBe(false);
    expect(parseTrustedProxy("", true).presets).toEqual(["vercel"]);
  });
  it("warns in production when unset, never in development", () => {
    expect(trustedProxyWarnings(parseTrustedProxy(undefined), true)[0]).toMatch(/TRUSTED_PROXY is not set in production/);
    expect(trustedProxyWarnings(parseTrustedProxy(undefined), false)).toEqual([]);
    expect(trustedProxyWarnings(parseTrustedProxy("loopback"), true)).toEqual([]);
    expect(trustedProxyWarnings(parseTrustedProxy("loopback,bogus"), true)).toEqual([expect.stringContaining("bogus")]);
  });
});

describe("resolveClientIp with presets (right-most untrusted)", () => {
  it("loopback: Apache/nginx on the same host appends the real client; client-written entries are ignored", () => {
    const cfg = parseTrustedProxy("loopback");
    // client sent "6.6.6.6", the local proxy appended the socket peer 198.51.100.4
    expect(resolveClientIp(H({ "x-forwarded-for": "6.6.6.6, 198.51.100.4" }), cfg)).toEqual({ ip: "198.51.100.4", source: "xff-trusted", spoofSuspect: false });
    // two local hops (e.g. Apache -> another local proxy)
    expect(resolveClientIp(H({ "x-forwarded-for": "198.51.100.4, 127.0.0.1" }), cfg).ip).toBe("198.51.100.4");
    // a health check from the proxy host itself
    expect(resolveClientIp(H({ "x-forwarded-for": "127.0.0.1" }), cfg).ip).toBe("127.0.0.1");
  });
  it("cloudflare: CF-Connecting-IP only when the nearest hop is a Cloudflare edge", () => {
    const cfg = parseTrustedProxy("loopback,cloudflare");
    const viaCf = H({ "x-forwarded-for": "6.6.6.6, 198.51.100.4, 162.158.1.2", "cf-connecting-ip": "198.51.100.4", "cf-ipcountry": "in" });
    expect(resolveClientIp(viaCf, cfg)).toEqual({ ip: "198.51.100.4", source: "cf-connecting-ip", spoofSuspect: false, country: "IN" });
    // Not from Cloudflare (direct to the origin's proxy): a forged CF-Connecting-IP / CF-IPCountry is ignored.
    const forged = H({ "x-forwarded-for": "203.0.113.9", "cf-connecting-ip": "1.1.1.1", "cf-ipcountry": "US" });
    expect(resolveClientIp(forged, cfg)).toEqual({ ip: "203.0.113.9", source: "xff-trusted", spoofSuspect: false });
    // No CF-Connecting-IP: the XFF walk skips the Cloudflare hop and keeps the country.
    const noHeader = H({ "x-forwarded-for": "198.51.100.4, 172.64.1.1", "cf-ipcountry": "IN" });
    expect(resolveClientIp(noHeader, cfg)).toEqual({ ip: "198.51.100.4", source: "xff-trusted", spoofSuspect: false, country: "IN" });
    // XX (unknown) is not a country
    expect(resolveClientIp(H({ "x-forwarded-for": "172.64.1.1", "cf-connecting-ip": "198.51.100.4", "cf-ipcountry": "XX" }), cfg).country).toBeUndefined();
  });
  it("vercel: uses Vercel's own forwarding headers", () => {
    const cfg = parseTrustedProxy("vercel");
    expect(resolveClientIp(H({ "x-vercel-forwarded-for": "198.51.100.4", "x-forwarded-for": "198.51.100.4", "x-vercel-ip-country": "IN" }), cfg)).toEqual({
      ip: "198.51.100.4", source: "vercel", spoofSuspect: false, country: "IN",
    });
    expect(resolveClientIp(H({ "x-real-ip": "198.51.100.5" }), cfg).ip).toBe("198.51.100.5");
    expect(resolveClientIp(H({ "x-forwarded-for": "198.51.100.6" }), cfg).ip).toBe("198.51.100.6");
  });
  it("IPv6 hops and a garbage hop", () => {
    const cfg = parseTrustedProxy("loopback,private");
    expect(resolveClientIp(H({ "x-forwarded-for": "2001:db8::7, fd00::1, ::1" }), cfg).ip).toBe("2001:db8::7");
    expect(resolveClientIp(H({ "x-forwarded-for": "2001:db8::7, junk, ::1" }), cfg)).toMatchObject({ ip: "unknown", spoofSuspect: true });
  });
});

describe("ipKey (rate-limit / block key, review 2026-11-24)", () => {
  it("IPv4: the address; IPv6: its /64, whatever the spelling; idempotent", () => {
    expect(ipKey("203.0.113.7")).toBe("203.0.113.7");
    expect(ipKey("::ffff:203.0.113.7")).toBe("203.0.113.7");
    expect(ipKey("2001:db8:1:2::a")).toBe("2001:db8:1:2::/64");
    expect(ipKey("2001:0db8:0001:0002:ffff:0:0:1")).toBe("2001:db8:1:2::/64");
    expect(ipKey("[2001:db8:1:2::3]:443")).toBe("2001:db8:1:2::/64");
    expect(ipKey(ipKey("2001:db8:1:2::a"))).toBe("2001:db8:1:2::/64");
    expect(ipKey("unknown")).toBe("unknown");
    expect(parseCidr(ipKey("2001:db8:1:2::a"))).toMatchObject({ v: 6, bits: 64 });
  });
  it("network for per-network caps: /24 or /48 (also from a key)", () => {
    expect(ipNetwork("203.0.113.7")).toBe("203.0.113.0/24");
    expect(ipNetwork("2001:db8:1:2::/64")).toBe("2001:db8:1::/48");
  });
  it("auto-block is refused in production on a direct origin, except on the E2E server", () => {
    const direct = parseTrustedProxy(undefined);
    expect(autoBlockTrustProblem(direct, { NODE_ENV: "production" } as NodeJS.ProcessEnv)).toMatch(/TRUSTED_PROXY not set/);
    expect(autoBlockTrustProblem(direct, { NODE_ENV: "production", E2E_SERVER_MODE: "start" } as NodeJS.ProcessEnv)).toBeNull();
    expect(autoBlockTrustProblem(direct, { NODE_ENV: "development" } as NodeJS.ProcessEnv)).toBeNull();
    expect(autoBlockTrustProblem(parseTrustedProxy("loopback"), { NODE_ENV: "production" } as NodeJS.ProcessEnv)).toBeNull();
    expect(trustedProxyWarnings(direct, true).join(" ")).toMatch(/Automatic blocking is DISABLED/);
  });
});
