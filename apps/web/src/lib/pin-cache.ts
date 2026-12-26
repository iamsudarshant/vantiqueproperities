/**
 * Browser cache for the main map's pins (owner request 2026-12-26: "load once and save in cache, then next time it
 * will load easily"). The pins of a query are kept in Cache Storage with the server's ETag: a cached copy is shown at
 * once, then revalidated (a 304 costs a few bytes); a changed data set replaces it. At most MAX_ENTRIES queries are
 * kept. Without Cache Storage (old browser, plain-http host, private mode) it is a normal fetch.
 */
import { withTimeout } from "./fetch-timeout";
import { hasConsent } from "./consent";

const CACHE_NAME = "vp-map-pins-v1";
const MAX_ENTRIES = 8;

/** Cache Storage, only with preference consent (lib/consent-shared): without it every visit downloads the pins. */
function cacheStorage(): CacheStorage | null {
  try {
    if (typeof window === "undefined" || !hasConsent("preferences")) return null;
    return typeof caches !== "undefined" && window.isSecureContext ? caches : null;
  } catch {
    return null;
  }
}

/**
 * Calls `onData` with the cached pins (if any) and again with fresh ones when the server has newer data.
 * Resolves when revalidation is done. Errors after a cached copy was shown are ignored.
 */
export async function loadCachedJson<T>(url: string, signal: AbortSignal, onData: (data: T, fromCache: boolean) => void): Promise<void> {
  const store = cacheStorage();
  const key = new URL(url, window.location.href).toString();
  let cache: Cache | null = null;
  let etag: string | null = null;
  if (store) {
    try {
      cache = await store.open(CACHE_NAME);
      const hit = await cache.match(key);
      if (hit) {
        etag = hit.headers.get("ETag");
        const data = (await hit.json()) as T;
        if (!signal.aborted) onData(data, true);
      }
    } catch {
      cache = null;
    }
  }
  if (signal.aborted) return;
  // no-store: skip the HTTP cache, so our own If-None-Match reaches the server and a 304 reaches us.
  const res = await fetch(key, { signal: withTimeout(signal, 30_000), cache: "no-store", headers: etag ? { "If-None-Match": etag } : {} });
  if (res.status === 304 || !res.ok) return;
  const copy = res.clone();
  const data = (await res.json()) as T;
  if (signal.aborted) return;
  onData(data, false);
  if (!cache || !res.headers.get("ETag")) return;
  try {
    await cache.delete(key);
    await cache.put(key, copy);
    const keys = await cache.keys();
    for (const old of keys.slice(0, Math.max(0, keys.length - MAX_ENTRIES))) await cache.delete(old);
  } catch {
    // quota or storage errors: the map still works, it just downloads again next time.
  }
}

/** Forget every cached pin set (sign-in / sign-out: staff and public visitors see different pins). */
export async function clearPinCache(): Promise<void> {
  try {
    if (typeof caches !== "undefined") await caches.delete(CACHE_NAME);
  } catch {
    // nothing to clear
  }
}
