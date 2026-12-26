/** Server address handling. Pure, unit-tested in tests/url.test.ts. */

export type UrlCheck = { ok: true; url: string; insecure: boolean } | { ok: false; reason: string };

const HOST = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/i;

/**
 * Validates and normalises a server address typed in Settings: `http(s)://host[:port]`, nothing else.
 * Trailing slashes are stripped; a missing scheme is an error (we never guess http vs https).
 * `insecure` is true for plain http (fine on office Wi-Fi, not over the internet).
 */
export function normalizeServerUrl(input: string): UrlCheck {
  const raw = input.trim().replace(/\/+$/, "");
  if (!raw) return { ok: false, reason: "Enter the server address." };
  if (!/^https?:\/\//i.test(raw)) return { ok: false, reason: "Start the address with https:// (or http:// on the office network)." };
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return { ok: false, reason: "That is not a valid address." };
  }
  if (u.username || u.password) return { ok: false, reason: "Don't put a user name or password in the address." };
  if (u.pathname !== "/" && u.pathname !== "") return { ok: false, reason: "Enter only the address and port, without a path (e.g. https://app.example.com)." };
  if (u.search || u.hash || /[?#]/.test(raw)) return { ok: false, reason: "Enter only the address and port, without ? or #." };
  const host = u.hostname;
  const ipv6 = host.startsWith("[") && host.endsWith("]");
  if (!ipv6 && !HOST.test(host)) return { ok: false, reason: "The host name is not valid." };
  // URL drops default ports (:443 / :80) — that's fine. Reject explicit out-of-range ports (URL throws on > 65535).
  if (u.port && (Number(u.port) < 1 || Number(u.port) > 65535)) return { ok: false, reason: "The port must be between 1 and 65535." };
  const url = `${u.protocol}//${u.host}`.toLowerCase();
  return { ok: true, url, insecure: u.protocol === "http:" };
}

/** Joins the server address and an API path ("/api/offline/ping"). */
export function apiUrl(server: string, path: string): string {
  return server.replace(/\/+$/, "") + (path.startsWith("/") ? path : `/${path}`);
}

/**
 * Where to load a media URL from:
 * - `media/…` (bundled in the app) → unchanged;
 * - `/uploads/…` (on the server) → `<server>/uploads/…`, or null without a server address;
 * - absolute http(s) URLs → unchanged; anything else → null.
 */
export function resolveMediaUrl(url: string | null | undefined, server: string | null): string | null {
  if (!url) return null;
  if (url.startsWith("media/")) return url;
  if (url.startsWith("/uploads/")) return server ? apiUrl(server, url) : null;
  if (/^https?:\/\//i.test(url)) return url;
  if (/^(blob:|data:image\/)/.test(url)) return url;
  return null;
}

/** A short, human device name for the server's device list, from the user agent ("Android · SM-X210", "iPad"). */
export function deviceName(ua: string): string {
  const android = /Android[^;)]*;\s*(?:[a-z]{2}[-_][a-z]{2};\s*)?([^;)]+?)(?:\s+Build\/|\))/i.exec(ua);
  if (android && android[1] && !/^(Linux|wv|K)$/i.test(android[1].trim())) return `Android · ${android[1].trim()}`.slice(0, 80);
  if (/Android/i.test(ua)) return "Android device";
  if (/iPad/.test(ua)) return "iPad";
  if (/iPhone/.test(ua)) return "iPhone";
  if (/Windows/.test(ua)) return "Windows browser";
  if (/Macintosh/.test(ua)) return "Mac browser";
  return "Offline app";
}
