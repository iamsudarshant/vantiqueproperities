/** Sends a browser error to /api/client-errors (at most 5 per page view; never throws). */
let sent = 0;

export function reportClientError(error: unknown, digest?: string) {
  if (typeof window === "undefined" || sent >= 5) return;
  const e = error instanceof Error ? error : new Error(typeof error === "string" ? error : "Non-Error thrown");
  // Noise from browser extensions and cancelled requests.
  if (/ResizeObserver loop|AbortError|chrome-extension:|moz-extension:|Load failed|NetworkError/i.test(`${e.name} ${e.message} ${e.stack ?? ""}`)) return;
  sent++;
  const body = JSON.stringify({ message: `${e.name}: ${e.message}`.slice(0, 1000), stack: e.stack?.slice(0, 8000) ?? null, path: window.location.pathname.slice(0, 500), digest: digest ?? null });
  try {
    const ok = navigator.sendBeacon?.("/api/client-errors", new Blob([body], { type: "application/json" }));
    if (!ok) void fetch("/api/client-errors", { method: "POST", body, headers: { "Content-Type": "application/json" }, keepalive: true }).catch(() => {});
  } catch {
    // reporting must never break the page
  }
}
