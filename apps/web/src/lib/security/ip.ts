import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";

/**
 * Client-IP extraction (contract C5). Shared by src/proxy.ts, lib/rate-limit.ts and lib/auth.ts.
 *
 * Trust model:
 *  - TRUSTED_PROXY unset (default, direct origin): Next.js writes the socket address into X-Forwarded-For when the
 *    client sent none. A client-sent multi-hop chain ("spoofed, real") is never trusted for its leftmost entries;
 *    only the last entry is used. NOTE: Next.js does not append the socket address when the client already sent the
 *    header, so a direct client can still choose its single XFF value. Production must therefore either run behind
 *    a reverse proxy that overwrites X-Forwarded-For (and set TRUSTED_PROXY), or accept this residual risk; the global
 *    route ceilings and per-route limits bound the damage. See docs/SECURITY.md.
 *  - TRUSTED_PROXY="127.0.0.1,::1,10.0.0.0/8" or presets ("loopback", "private", "cloudflare", "vercel"):
 *    X-Forwarded-For is walked from the right, skipping trusted proxy addresses; the first untrusted entry is the
 *    client. X-Real-IP is used only when XFF is absent. `cloudflare` also honours CF-Connecting-IP when the nearest
 *    hop is a Cloudflare edge; `vercel` reads Vercel's own forwarding headers (see resolveClientIp).
 *
 * src/proxy.ts resolves the address once per request and forwards it in `x-vp-client-ip` with an HMAC made from a
 * per-process random key, so route handlers can trust it and a client cannot forge it.
 */

export const CLIENT_IP_HEADER = "x-vp-client-ip";
export const UNKNOWN_IP = "unknown";

/* ---------- Parsing ---------- */

/** Canonical form of an address: strips brackets, ports, zone ids and IPv4-mapped IPv6 prefixes. Null if invalid. */
export function normalizeIp(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let s = String(raw).trim().replace(/^"|"$/g, "");
  if (!s || s.length > 64) return null;
  // "[2001:db8::1]:443" / "[::1]"
  const bracket = s.match(/^\[([^\]]+)\](?::\d+)?$/);
  if (bracket) s = bracket[1];
  // "203.0.113.7:51234"
  else if (/^\d{1,3}(\.\d{1,3}){3}:\d+$/.test(s)) s = s.slice(0, s.lastIndexOf(":"));
  s = s.replace(/%[\w.-]+$/, ""); // zone id
  const mapped = s.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i);
  if (mapped) s = mapped[1];
  const v = isIP(s);
  if (v === 4) return s;
  if (v === 6) return s.toLowerCase();
  return null;
}

function ipv4ToBigInt(ip: string): bigint {
  return ip.split(".").reduce((acc, o) => (acc << BigInt(8)) + BigInt(Number(o)), BigInt(0));
}

function ipv6ToBigInt(ip: string): bigint {
  let s = ip;
  // Embedded IPv4 tail ("::ffff:1.2.3.4" is normalised away, but "64:ff9b::1.2.3.4" may remain).
  const v4 = s.match(/(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (v4) {
    const n = ipv4ToBigInt(v4[1]);
    s = s.slice(0, -v4[1].length) + ((n >> BigInt(16)) & BigInt(0xffff)).toString(16) + ":" + (n & BigInt(0xffff)).toString(16);
  }
  const [head, tail] = s.split("::");
  const h = head ? head.split(":") : [];
  const t = tail !== undefined ? (tail ? tail.split(":") : []) : [];
  const groups = tail !== undefined ? [...h, ...Array(8 - h.length - t.length).fill("0"), ...t] : h;
  return groups.reduce((acc, g) => (acc << BigInt(16)) + BigInt(parseInt(g || "0", 16)), BigInt(0));
}

export type Cidr = { v: 4 | 6; base: bigint; bits: number; text: string };

/** Parses "1.2.3.4", "1.2.3.0/24", "2001:db8::/32". Host bits are masked off. Null if invalid. */
export function parseCidr(raw: string): Cidr | null {
  const [addrRaw, bitsRaw, extra] = String(raw ?? "").trim().split("/");
  if (extra !== undefined) return null;
  const addr = normalizeIp(addrRaw);
  if (!addr) return null;
  const v = isIP(addr) as 4 | 6;
  const max = v === 4 ? 32 : 128;
  const bits = bitsRaw === undefined ? max : /^\d{1,3}$/.test(bitsRaw) ? Number(bitsRaw) : NaN;
  if (!Number.isInteger(bits) || bits < 0 || bits > max) return null;
  const n = v === 4 ? ipv4ToBigInt(addr) : ipv6ToBigInt(addr);
  const shift = BigInt(max - bits);
  const base = (n >> shift) << shift;
  return { v, base, bits, text: bits === max ? addr : `${addr}/${bits}` };
}

/** True when `ip` falls inside `cidr`. */
export function ipInCidr(ip: string, cidr: Cidr | string): boolean {
  const c = typeof cidr === "string" ? parseCidr(cidr) : cidr;
  const a = normalizeIp(ip);
  if (!c || !a) return false;
  const v = isIP(a);
  if (v !== c.v) return false;
  const max = v === 4 ? 32 : 128;
  const n = v === 4 ? ipv4ToBigInt(a) : ipv6ToBigInt(a);
  const shift = BigInt(max - c.bits);
  return (n >> shift) << shift === c.base;
}

export function isLoopback(ip: string): boolean {
  const a = normalizeIp(ip);
  return !!a && (a === "::1" || ipInCidr(a, "127.0.0.0/8"));
}

/** Coarse network for privacy-conscious logs: /24 for IPv4, /48 for IPv6. */
export function ipPrefix(ip: string): string | null {
  const a = normalizeIp(ip);
  if (!a) return null;
  if (isIP(a) === 4) return `${a.split(".").slice(0, 3).join(".")}.0/24`;
  return ipv6PrefixText(a, 48);
}

/** "2001:db8:1:2::/64" style text of the first `groups` 16-bit groups of an address (host bits dropped). */
function ipv6PrefixText(a: string, bits: 48 | 64): string | null {
  const c = parseCidr(`${a}/${bits}`);
  if (!c) return null;
  const hex = c.base.toString(16).padStart(32, "0");
  const groups = Array.from({ length: bits / 16 }, (_, i) => hex.slice(i * 4, i * 4 + 4).replace(/^0+(?=.)/, ""));
  return `${groups.join(":")}::/${bits}`;
}

/**
 * Key for every anti-scraping counter (gate limits, route limits, risk tracker, card budgets) and for automatic
 * blocks: the address itself for IPv4, its /64 network for IPv6. An IPv6 client normally controls a whole /64 and
 * can use a new source address per request; keyed per address it would get a fresh bucket every time and never
 * collect strikes. Logs and incidents keep the full address. Idempotent: a key (or anything that is not an
 * address) is returned unchanged.
 */
export function ipKey(ip: string): string {
  const a = normalizeIp(ip);
  if (!a) return ip;
  if (isIP(a) === 4) return a;
  return ipv6PrefixText(a, 64) ?? a;
}

/** Network an automatic block of `ip` should cover: the address (IPv4) or its /64 (IPv6). Same as ipKey. */
export const autoBlockTarget = ipKey;

/** Wider network used to cap automatic blocks per neighbourhood: /24 (IPv4) or /48 (IPv6). */
export function ipNetwork(ip: string): string | null {
  return ipPrefix(ip.includes("/") ? ip.slice(0, ip.indexOf("/")) : ip);
}

/* ---------- Trusted proxies ---------- */

/**
 * Cloudflare's published edge ranges (https://www.cloudflare.com/ips/, checked 2026-11-24). Used by the
 * `cloudflare` preset. If Cloudflare adds a range, append it to TRUSTED_PROXY until this list is updated.
 */
export const CLOUDFLARE_RANGES = [
  "173.245.48.0/20", "103.21.244.0/22", "103.22.200.0/22", "103.31.4.0/22", "141.101.64.0/18", "108.162.192.0/18",
  "190.93.240.0/20", "188.114.96.0/20", "197.234.240.0/22", "198.41.128.0/17", "162.158.0.0/15", "104.16.0.0/13",
  "104.24.0.0/14", "172.64.0.0/13", "131.0.72.0/22",
  "2400:cb00::/32", "2606:4700::/32", "2803:f800::/32", "2405:b500::/32", "2405:8100::/32", "2a06:98c0::/29", "2c0f:f248::/32",
] as const;

/** Named TRUSTED_PROXY presets (case-insensitive). `vercel` is handled separately (no address list). */
export const PROXY_PRESETS: Record<string, readonly string[]> = {
  /** A reverse proxy on the same host (Apache/XAMPP, nginx, IIS ARR, Caddy) in front of `next start`. */
  loopback: ["127.0.0.0/8", "::1"],
  /** Private networks: a load balancer or container network (Docker, Kubernetes). */
  private: ["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "fc00::/7"],
  /** Cloudflare edge; also enables CF-Connecting-IP when the nearest hop is a Cloudflare address. */
  cloudflare: CLOUDFLARE_RANGES,
};

export type TrustConfig = {
  /** Trusted proxy hops (presets expanded). Empty = direct origin. */
  list: Cidr[];
  /** `cloudflare` preset: honour CF-Connecting-IP / CF-IPCountry when the nearest hop is a Cloudflare edge. */
  cloudflare: boolean;
  /** `vercel` preset (or VERCEL=1 with TRUSTED_PROXY unset): Vercel's edge overwrites the forwarding headers. */
  vercel: boolean;
  presets: string[];
  invalid: string[];
  raw: string;
};

let trustCache: { key: string; cfg: TrustConfig } | null = null;

/**
 * Parses TRUSTED_PROXY: a comma/space separated list of IPs, CIDRs and presets (`loopback`, `private`,
 * `cloudflare`, `vercel`), e.g. "loopback,cloudflare" or "127.0.0.1,::1,10.0.0.0/8". Invalid entries are ignored
 * and reported in `invalid`. On Vercel (VERCEL=1) an unset TRUSTED_PROXY means the `vercel` preset.
 */
export function parseTrustedProxy(raw: string | undefined, onVercel = false): TrustConfig {
  const r = (raw ?? "").trim();
  const cfg: TrustConfig = { list: [], cloudflare: false, vercel: false, presets: [], invalid: [], raw: r };
  const parts = r.split(/[\s,]+/).filter(Boolean);
  if (!parts.length && onVercel) parts.push("vercel");
  for (const part of parts) {
    const name = part.toLowerCase();
    if (name === "vercel") {
      cfg.vercel = true;
      cfg.presets.push(name);
      continue;
    }
    const preset = Object.prototype.hasOwnProperty.call(PROXY_PRESETS, name) ? PROXY_PRESETS[name] : undefined;
    if (preset) {
      cfg.presets.push(name);
      if (name === "cloudflare") cfg.cloudflare = true;
      for (const c of preset) cfg.list.push(parseCidr(c)!);
      continue;
    }
    const c = parseCidr(part);
    if (c) cfg.list.push(c);
    else cfg.invalid.push(part.slice(0, 60));
  }
  return cfg;
}

/** Cached TrustConfig for the current environment. */
export function trustConfig(raw: string | undefined = process.env.TRUSTED_PROXY): TrustConfig {
  const onVercel = process.env.VERCEL === "1";
  const key = `${onVercel ? "v" : "-"}|${(raw ?? "").trim()}`;
  if (trustCache && trustCache.key === key) return trustCache.cfg;
  const cfg = parseTrustedProxy(raw, onVercel);
  for (const bad of cfg.invalid) console.warn(`[security] TRUSTED_PROXY entry ignored (not an IP, CIDR or preset): ${bad}`);
  trustCache = { key, cfg };
  return cfg;
}

/** TRUSTED_PROXY as parsed CIDRs (presets expanded). Kept for callers that only need the hop list. */
export function trustedProxies(raw: string | undefined = process.env.TRUSTED_PROXY): Cidr[] {
  return trustConfig(raw).list;
}

/** True when no proxy is trusted at all (direct origin): a client can pick its own single X-Forwarded-For value. */
export function isDirectOrigin(cfg: TrustConfig = trustConfig()): boolean {
  return !cfg.list.length && !cfg.vercel;
}

/** Deployment warnings for the startup log and Admin → Security. Empty when the configuration looks right. */
export function trustedProxyWarnings(cfg: TrustConfig = trustConfig(), production = process.env.NODE_ENV === "production"): string[] {
  const out: string[] = [];
  if (production && isDirectOrigin(cfg)) {
    out.push(
      "TRUSTED_PROXY is not set in production: a client reaching the app directly can choose its own X-Forwarded-For value and " +
        "get a fresh rate-limit bucket (and dodge blocks) per request. Put a reverse proxy in front that sets X-Forwarded-For, " +
        "firewall the app port, and set TRUSTED_PROXY (e.g. 'loopback', 'loopback,cloudflare' or 'vercel'). See docs/SECURITY.md.",
    );
    out.push(
      "Automatic blocking is DISABLED until TRUSTED_PROXY is set: on a direct origin a client could name any address in " +
        "X-Forwarded-For and get it blocked (a customer's office, your own IP, a real Googlebot). Risky visitors are only " +
        "logged as 'would block'; rate limits still apply.",
    );
  }
  for (const bad of cfg.invalid) out.push(`TRUSTED_PROXY entry ignored (not an IP, CIDR or preset): ${bad}`);
  return out;
}

/**
 * Automatic blocks are refused in production on a direct origin (TRUSTED_PROXY unset): the client chooses its own
 * single X-Forwarded-For value there, so it could get any address blocked. The E2E server (E2E_SERVER_MODE) runs a
 * production build on loopback and keeps auto-blocking for its tests.
 */
export function autoBlockTrustProblem(cfg: TrustConfig = trustConfig(), env: NodeJS.ProcessEnv = process.env): string | null {
  if (env.NODE_ENV !== "production" || env.E2E_SERVER_MODE) return null;
  return isDirectOrigin(cfg) ? "TRUSTED_PROXY not set (direct origin: X-Forwarded-For is client-chosen)" : null;
}

declare global {
  var __vpTrustWarned: boolean | undefined;
}

/** Logs trustedProxyWarnings() once per process (called when the proxy module loads). */
export function warnTrustedProxyOnce(): void {
  if (globalThis.__vpTrustWarned) return;
  globalThis.__vpTrustWarned = true;
  try {
    for (const w of trustedProxyWarnings()) console.warn(`[security] ${w}`);
  } catch {
    // never break startup
  }
}

export type ResolvedIp = {
  ip: string;
  source: "xff-trusted" | "xff-direct" | "x-real-ip" | "cf-connecting-ip" | "vercel" | "none";
  spoofSuspect: boolean;
  /** ISO country code, only from a trusted edge header (CF-IPCountry, X-Vercel-IP-Country). Never looked up. */
  country?: string;
};

function edgeCountry(v: string | null): string | undefined {
  const c = (v ?? "").trim().toUpperCase();
  return /^[A-Z0-9]{2}$/.test(c) && c !== "XX" ? c : undefined;
}

function withCountry(r: ResolvedIp, country: string | undefined): ResolvedIp {
  return country ? { ...r, country } : r;
}

let cfCidrs: Cidr[] | null = null;
function isCloudflare(ip: string): boolean {
  cfCidrs ??= CLOUDFLARE_RANGES.map((c) => parseCidr(c)!);
  return cfCidrs.some((c) => ipInCidr(ip, c));
}

const NO_TRUST: Omit<TrustConfig, "list"> = { cloudflare: false, vercel: false, presets: [], invalid: [], raw: "" };

/**
 * Resolves the client address from raw request headers (no proxy-signed header).
 *
 *  - Direct origin (nothing trusted): only the LAST X-Forwarded-For entry is used (Next.js writes the socket
 *    address there when the client sent none); X-Real-IP is ignored.
 *  - Trusted hops: X-Forwarded-For is walked from the right, skipping trusted proxy addresses; the right-most
 *    untrusted entry is the client. With the `cloudflare` preset, CF-Connecting-IP is used instead when the nearest
 *    hop (the right-most entry, written by our own reverse proxy from its socket peer) is a Cloudflare edge address.
 *  - `vercel`: X-Vercel-Forwarded-For / X-Real-IP, which Vercel's edge overwrites.
 * Pure apart from reading TRUSTED_PROXY / VERCEL when `trusted` is not passed.
 */
export function resolveClientIp(h: Headers, trusted: Cidr[] | TrustConfig = trustConfig()): ResolvedIp {
  const cfg: TrustConfig = Array.isArray(trusted) ? { ...NO_TRUST, list: trusted } : trusted;
  const chain = (h.get("x-forwarded-for") ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(-20);
  if (cfg.vercel) {
    const country = edgeCountry(h.get("x-vercel-ip-country"));
    const v = normalizeIp((h.get("x-vercel-forwarded-for") ?? "").split(",")[0]) ?? normalizeIp(h.get("x-real-ip"));
    if (v) return withCountry({ ip: v, source: "vercel", spoofSuspect: false }, country);
    if (!cfg.list.length) {
      // Vercel overwrites X-Forwarded-For with the client address.
      const a = normalizeIp(chain[0]);
      return a ? withCountry({ ip: a, source: "vercel", spoofSuspect: false }, country) : { ip: UNKNOWN_IP, source: "none", spoofSuspect: false };
    }
  }
  if (cfg.list.length) {
    const inList = (a: string) => cfg.list.some((c) => ipInCidr(a, c));
    const peer = normalizeIp(chain[chain.length - 1]);
    if (cfg.cloudflare && peer && isCloudflare(peer)) {
      const cf = normalizeIp(h.get("cf-connecting-ip"));
      if (cf) return withCountry({ ip: cf, source: "cf-connecting-ip", spoofSuspect: false }, edgeCountry(h.get("cf-ipcountry")));
    }
    let viaCloudflare = false;
    for (let i = chain.length - 1; i >= 0; i--) {
      const a = normalizeIp(chain[i]);
      if (!a) return { ip: UNKNOWN_IP, source: "xff-trusted", spoofSuspect: true }; // garbage before a trusted hop
      if (!inList(a)) {
        const country = cfg.cloudflare && viaCloudflare ? edgeCountry(h.get("cf-ipcountry")) : undefined;
        return withCountry({ ip: a, source: "xff-trusted", spoofSuspect: false }, country);
      }
      if (cfg.cloudflare && isCloudflare(a)) viaCloudflare = true;
    }
    if (chain.length) {
      // Every hop is a trusted proxy (e.g. a health check from the proxy host itself).
      const a = normalizeIp(chain[0]);
      if (a) return { ip: a, source: "xff-trusted", spoofSuspect: false };
    }
    const real = normalizeIp(h.get("x-real-ip"));
    if (real) return { ip: real, source: "x-real-ip", spoofSuspect: false };
    return { ip: UNKNOWN_IP, source: "none", spoofSuspect: false };
  }
  // Direct origin: never trust the leftmost (client-written) entries of a chain.
  if (chain.length) {
    const a = normalizeIp(chain[chain.length - 1]);
    return { ip: a ?? UNKNOWN_IP, source: "xff-direct", spoofSuspect: chain.length > 1 || !a };
  }
  return { ip: UNKNOWN_IP, source: "none", spoofSuspect: false };
}

/* ---------- Proxy-signed header ---------- */

declare global {
  var __vpIpSignKey: Buffer | undefined;
}

/** Per-process random key shared (in-process) by the Node-runtime proxy and the route handlers. */
function signKey(): Buffer {
  globalThis.__vpIpSignKey ??= randomBytes(32);
  return globalThis.__vpIpSignKey;
}

function sig(ip: string): string {
  return createHmac("sha256", signKey()).update(ip).digest("base64url").slice(0, 22);
}

/** Per-process HMAC for other proxy-to-app markers (e.g. the validated-session marker in session.ts). */
export function processSignature(value: string): string {
  return sig(value);
}

/** Value for the `x-vp-client-ip` request header: "<ip>~<hmac>". */
export function signClientIp(ip: string): string {
  return `${ip}~${sig(ip)}`;
}

/** Verifies a signed `x-vp-client-ip` value; returns the address, or null when absent, malformed or forged. */
export function verifySignedClientIp(value: string | null | undefined): string | null {
  if (!value) return null;
  const at = value.lastIndexOf("~");
  if (at <= 0) return null;
  const ip = value.slice(0, at);
  const given = Buffer.from(value.slice(at + 1));
  const want = Buffer.from(sig(ip));
  if (given.length !== want.length || !timingSafeEqual(given, want)) return null;
  return ip === UNKNOWN_IP ? ip : normalizeIp(ip);
}

/**
 * Client IP for route handlers, server actions and auth (contract C5). Honours the proxy-signed `x-vp-client-ip`;
 * falls back to resolveClientIp (XFF only through TRUSTED_PROXY rules) when the proxy did not run.
 */
export function clientIpFromHeaders(h: Headers): string {
  return verifySignedClientIp(h.get(CLIENT_IP_HEADER)) ?? resolveClientIp(h).ip;
}
