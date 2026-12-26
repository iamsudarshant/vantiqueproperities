/**
 * SSRF guard for outbound requests to third-party URLs (developer sites, image hosts).
 *
 * Every URL - the first request and every redirect hop, because callers use `redirect: "manual"` and send each
 * hop through the guarded fetch - must be http(s), and its host must resolve ONLY to public unicast addresses.
 * Private, loopback, link-local, CGNAT, multicast, reserved and documentation ranges are refused, for IPv4 and
 * IPv6 (including IPv4-mapped / NAT64 / 6to4 / Teredo forms that embed an IPv4 address).
 *
 * Residual risk: the address is checked at lookup time and fetch() resolves again (DNS rebinding with a very
 * short TTL). Closing that needs a pinned-address dispatcher (undici Agent with a custom `connect.lookup`).
 */
import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;
/** Resolves a host name to all of its addresses. */
export type HostLookup = (host: string) => Promise<string[]>;

export class BlockedUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BlockedUrlError";
  }
}

export const systemLookup: HostLookup = async (host) => (await dnsLookup(host, { all: true, verbatim: true })).map((a) => a.address);

function parseV4(ip: string): number[] | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  const out = parts.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : NaN));
  return out.every((n) => n >= 0 && n <= 255) ? out : null;
}

function v4Blocked([a, b, c]: number[]): boolean {
  return (
    a === 0 || // "this network"
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) || // CGNAT
    (a === 169 && b === 254) || // link-local (cloud metadata 169.254.169.254)
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && c === 0) || // IETF protocol assignments
    (a === 192 && b === 0 && c === 2) || // TEST-NET-1
    (a === 192 && b === 88 && c === 99) || // 6to4 relay anycast
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) || // benchmarking
    (a === 198 && b === 51 && c === 100) || // TEST-NET-2
    (a === 203 && b === 0 && c === 113) || // TEST-NET-3
    a >= 224 // multicast, reserved, broadcast
  );
}

/** Expands an IPv6 address (optionally with an embedded dotted IPv4 tail and/or a zone id) to 8 hextets. */
function parseV6(ip: string): number[] | null {
  let s = ip.toLowerCase();
  const zone = s.indexOf("%");
  if (zone >= 0) s = s.slice(0, zone);
  let tail: number[] = [];
  const lastColon = s.lastIndexOf(":");
  if (s.slice(lastColon + 1).includes(".")) {
    const v4 = parseV4(s.slice(lastColon + 1));
    if (!v4) return null;
    tail = [(v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3]];
    const prefix = s.slice(0, lastColon + 1); // e.g. "::ffff:" or "::"
    s = prefix.endsWith("::") ? prefix : prefix.slice(0, -1);
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const toNums = (h: string) => (h === "" ? [] : h.split(":").map((x) => (/^[0-9a-f]{1,4}$/.test(x) ? parseInt(x, 16) : NaN)));
  const head = toNums(halves[0]);
  const rest = halves.length === 2 ? toNums(halves[1]) : [];
  const want = 8 - tail.length;
  let words: number[];
  if (halves.length === 2) {
    const fill = want - head.length - rest.length;
    if (fill < 0) return null;
    words = [...head, ...new Array(fill).fill(0), ...rest];
  } else {
    words = head;
  }
  words = [...words, ...tail];
  return words.length === 8 && words.every((n) => Number.isInteger(n) && n >= 0 && n <= 0xffff) ? words : null;
}

function v6Blocked(w: number[]): boolean {
  const embeddedV4 = (hi: number, lo: number) => v4Blocked([hi >> 8, hi & 0xff, lo >> 8, lo & 0xff]);
  if (w.every((x) => x === 0)) return true; // ::
  if (w.slice(0, 7).every((x) => x === 0) && w[7] === 1) return true; // ::1
  if (w.slice(0, 5).every((x) => x === 0) && w[5] === 0xffff) return embeddedV4(w[6], w[7]); // ::ffff:a.b.c.d
  if (w.slice(0, 6).every((x) => x === 0)) return true; // deprecated IPv4-compatible ::a.b.c.d
  if (w[0] === 0x64 && w[1] === 0xff9b && w.slice(2, 6).every((x) => x === 0)) return embeddedV4(w[6], w[7]); // NAT64
  if (w[0] === 0x64 && w[1] === 0xff9b && w[2] === 1) return true; // local-use NAT64 64:ff9b:1::/48
  if (w[0] === 0x2002) return embeddedV4(w[1], w[2]); // 6to4
  if (w[0] === 0x2001 && w[1] === 0) return true; // Teredo (embeds an obfuscated IPv4)
  if (w[0] === 0x2001 && w[1] === 0xdb8) return true; // documentation
  if (w[0] === 0x0100 && w.slice(1, 4).every((x) => x === 0)) return true; // discard-only 100::/64
  if ((w[0] & 0xfe00) === 0xfc00) return true; // unique local fc00::/7
  if ((w[0] & 0xffc0) === 0xfe80) return true; // link-local fe80::/10
  if ((w[0] & 0xffc0) === 0xfec0) return true; // site-local (deprecated) fec0::/10
  if ((w[0] & 0xff00) === 0xff00) return true; // multicast
  return false;
}

/** True when the IP literal is NOT a public unicast address (unparseable input counts as blocked). */
export function isBlockedAddress(ip: string): boolean {
  const s = ip.replace(/^\[|\]$/g, "");
  const kind = isIP(s.split("%")[0]);
  if (kind === 4) {
    const v4 = parseV4(s);
    return !v4 || v4Blocked(v4);
  }
  if (kind === 6) {
    const v6 = parseV6(s);
    return !v6 || v6Blocked(v6);
  }
  return true;
}

/**
 * Throws BlockedUrlError unless the URL is http(s) without credentials and its host resolves only to public
 * addresses. Returns the parsed URL.
 */
export async function assertPublicUrl(raw: string, lookup: HostLookup = systemLookup): Promise<URL> {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new BlockedUrlError(`blocked: invalid URL`);
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new BlockedUrlError(`blocked: ${u.protocol} URLs are not fetched`);
  if (u.username || u.password) throw new BlockedUrlError("blocked: URLs with credentials are not fetched");
  // WHATWG URL already normalises decimal/hex/octal IPv4 forms (http://2130706433/ → 127.0.0.1).
  const host = u.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();
  if (!host) throw new BlockedUrlError("blocked: no host");
  if (isIP(host)) {
    if (isBlockedAddress(host)) throw new BlockedUrlError(`blocked: private or reserved address ${host}`);
    return u;
  }
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal") || !host.includes(".")) {
    throw new BlockedUrlError(`blocked: internal host name ${host}`);
  }
  let addrs: string[];
  try {
    addrs = await lookup(host);
  } catch (e) {
    throw new BlockedUrlError(`DNS lookup failed for ${host}${e instanceof Error && "code" in e ? ` (${String((e as { code?: unknown }).code)})` : ""}`);
  }
  if (!addrs.length) throw new BlockedUrlError(`DNS lookup returned no address for ${host}`);
  const bad = addrs.find(isBlockedAddress);
  if (bad) throw new BlockedUrlError(`blocked: ${host} resolves to private or reserved address ${bad}`);
  return u;
}

/**
 * Wraps a fetch so that every request URL is checked with `assertPublicUrl` first, and automatic redirect following
 * is never used (callers must handle redirects hop by hop, so each hop passes through this guard again).
 */
export function publicOnlyFetch(fetchImpl: FetchLike = (u, i) => fetch(u, i), lookup: HostLookup = systemLookup): FetchLike {
  return async (url, init) => {
    await assertPublicUrl(url, lookup);
    return fetchImpl(url, { ...init, redirect: "manual" });
  };
}
