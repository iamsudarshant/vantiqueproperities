import { describe, expect, it, vi } from "vitest";
import { assertPublicUrl, BlockedUrlError, isBlockedAddress, publicOnlyFetch } from "./ssrf";
import { AssetFetcher } from "../assets/download";
import { PoliteFetcher } from "../enrich/fetcher";

describe("isBlockedAddress", () => {
  it.each([
    "0.0.0.0", "10.1.2.3", "100.64.0.1", "127.0.0.1", "127.255.255.254", "169.254.169.254", "172.16.0.1", "172.31.255.255",
    "192.0.0.8", "192.0.2.1", "192.168.1.1", "198.18.0.1", "198.51.100.7", "203.0.113.9", "224.0.0.1", "239.1.1.1", "240.0.0.1", "255.255.255.255",
    "::", "::1", "[::1]", "fe80::1", "fe80::1%eth0", "fc00::1", "fd12:3456::1", "fec0::1", "ff02::1",
    "::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:10.0.0.1", "::ffff:169.254.169.254", "::127.0.0.1",
    "64:ff9b::a9fe:a9fe", "64:ff9b::10.0.0.1", "2002:7f00:1::", "2002:c0a8:101::1", "2001::1", "2001:db8::1", "100::1",
    "not-an-ip", "", "1.2.3", "1.2.3.256",
  ])("blocks %s", (ip) => expect(isBlockedAddress(ip)).toBe(true));

  it.each(["8.8.8.8", "1.1.1.1", "13.235.1.1", "100.63.255.255", "100.128.0.1", "172.15.0.1", "172.32.0.1", "192.169.0.1",
    "2606:4700:4700::1111", "2404:6800:4009:80b::200e", "::ffff:8.8.8.8", "64:ff9b::808:808", "2002:808:808::1"])(
    "allows public %s", (ip) => expect(isBlockedAddress(ip)).toBe(false),
  );
});

describe("assertPublicUrl", () => {
  const lookup = (map: Record<string, string[]>) => async (h: string) => {
    if (!(h in map)) throw Object.assign(new Error("ENOTFOUND"), { code: "ENOTFOUND" });
    return map[h];
  };
  it("rejects literal private IPs in every URL spelling", async () => {
    for (const u of ["http://127.0.0.1/", "http://2130706433/", "http://0x7f.1/", "http://0177.0.0.1/", "http://[::1]/", "http://[::ffff:127.0.0.1]/",
      "http://169.254.169.254/latest/meta-data/", "http://10.0.0.1:8080/", "http://[fe80::1]/"]) {
      await expect(assertPublicUrl(u, lookup({})), u).rejects.toBeInstanceOf(BlockedUrlError);
    }
  });
  it("rejects internal names, non-http schemes and credentials", async () => {
    for (const u of ["http://localhost/", "http://foo.localhost/", "http://printer.local/", "http://intranet/", "file:///etc/passwd", "ftp://dev.com/", "http://u:p@dev.com/", "gopher://dev.com/"]) {
      await expect(assertPublicUrl(u, lookup({ "dev.com": ["93.184.216.34"] })), u).rejects.toBeInstanceOf(BlockedUrlError);
    }
  });
  it("resolves DNS and rejects a host if ANY address is private (IPv4 or IPv6)", async () => {
    const l = lookup({ "ok.com": ["93.184.216.34", "2606:2800:220:1::1"], "evil.com": ["93.184.216.34", "10.0.0.5"], "evil6.com": ["fd00::1"], "rebind.com": ["::ffff:192.168.0.1"] });
    await expect(assertPublicUrl("https://ok.com/x", l)).resolves.toBeInstanceOf(URL);
    await expect(assertPublicUrl("https://evil.com/x", l)).rejects.toThrow(/10\.0\.0\.5/);
    await expect(assertPublicUrl("https://evil6.com/x", l)).rejects.toThrow(/fd00::1/);
    await expect(assertPublicUrl("https://rebind.com/x", l)).rejects.toThrow(/private/);
    await expect(assertPublicUrl("https://nxdomain.com/x", l)).rejects.toThrow(/DNS lookup failed/);
  });
  it("allows a public IP literal", async () => {
    await expect(assertPublicUrl("http://93.184.216.34/", lookup({}))).resolves.toBeInstanceOf(URL);
  });
});

describe("publicOnlyFetch", () => {
  it("never calls the network for a blocked URL and forces manual redirects", async () => {
    const inner = vi.fn(async () => new Response("ok"));
    const f = publicOnlyFetch(inner, async () => ["93.184.216.34"]);
    await expect(f("http://127.0.0.1/")).rejects.toBeInstanceOf(BlockedUrlError);
    expect(inner).not.toHaveBeenCalled();
    await f("https://dev.com/", { redirect: "follow" });
    expect(inner).toHaveBeenCalledWith("https://dev.com/", expect.objectContaining({ redirect: "manual" }));
  });
});

/** Regression: the crawlers used to fetch any address, including redirect targets on the LAN / cloud metadata. */
describe("crawler SSRF regression", () => {
  const dns: Record<string, string[]> = { "dev.com": ["93.184.216.34"], "www.dev.com": ["93.184.216.34"], "internal.dev.com": ["10.0.0.7"], "img.cdn.com": ["93.184.216.35"] };
  const lookup = async (h: string) => dns[h] ?? [];
  const deps = (routes: Record<string, Response | (() => Response)>) => {
    const calls: string[] = [];
    return {
      calls,
      deps: {
        lookup,
        sleep: async () => {},
        now: () => 0,
        fetchImpl: async (u: string) => {
          calls.push(u);
          const r = routes[u];
          return typeof r === "function" ? r() : r ?? new Response("nf", { status: 404 });
        },
      },
    };
  };

  it("PoliteFetcher refuses a start URL whose host resolves privately (robots.txt never requested)", async () => {
    const n = deps({});
    const f = new PoliteFetcher(n.deps);
    const r = await f.get("https://internal.dev.com/projects/a");
    expect(r.ok).toBe(false);
    expect(n.calls).toEqual([]);
  });

  it("PoliteFetcher refuses a same-site redirect hop to a private literal (http://www.dev.com → 127.0.0.1 is off-site anyway; an IP host is blocked)", async () => {
    const n = deps({
      "https://dev.com/robots.txt": () => new Response("User-agent: *\nDisallow:\n", { headers: { "content-type": "text/plain" } }),
      "https://dev.com/projects/a": () => new Response("", { status: 302, headers: { location: "http://169.254.169.254/latest/meta-data/" } }),
    });
    const r = await new PoliteFetcher(n.deps).get("https://dev.com/projects/a");
    expect(r.ok).toBe(false);
    expect(n.calls.some((c) => c.includes("169.254"))).toBe(false);
  });

  it("AssetFetcher refuses an image redirect into a private network", async () => {
    const n = deps({
      "https://img.cdn.com/robots.txt": () => new Response("", { status: 404 }),
      "https://img.cdn.com/a.jpg": () => new Response("", { status: 302, headers: { location: "http://192.168.1.1/admin.png" } }),
      "http://192.168.1.1/robots.txt": () => new Response("", { status: 404 }),
      "http://192.168.1.1/admin.png": () => new Response("PNG", { headers: { "content-type": "image/png" } }),
    });
    const r = await new AssetFetcher(n.deps).getImage("https://img.cdn.com/a.jpg");
    expect(r.ok).toBe(false);
    expect(n.calls.filter((c) => c.includes("192.168"))).toEqual([]);
  });
});
