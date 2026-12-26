/** GPS fix selection for "Use GPS". Pure, unit-tested in tests/geo.test.ts. */

export type Fix = { lat: number; lng: number; accuracy: number; at: number };

/** Total time to collect fixes. */
export const GPS_WINDOW_MS = 15_000;
/** Stop early once a fix is at least this accurate (metres). */
export const GPS_GOOD_ENOUGH_M = 15;

/** Keeps the more accurate fix (ties: the newer one). Ignores fixes without a usable accuracy. */
export function betterFix(best: Fix | null, next: Fix): Fix | null {
  if (!Number.isFinite(next.accuracy) || next.accuracy <= 0 || !Number.isFinite(next.lat) || !Number.isFinite(next.lng)) return best;
  if (!best) return next;
  return next.accuracy <= best.accuracy ? next : best;
}

/** True when collection should stop: a good-enough fix, or the window has passed. */
export function gpsDone(best: Fix | null, startedAt: number, now: number): boolean {
  return (best != null && best.accuracy <= GPS_GOOD_ENOUGH_M) || now - startedAt >= GPS_WINDOW_MS;
}

/** Accuracy as the server accepts it: whole metres, 1–5000. */
export function clampAccuracy(m: number): number {
  if (!Number.isFinite(m)) return 5000;
  return Math.min(5000, Math.max(1, Math.round(m)));
}

/** The Mumbai region the app's map covers (same as the map's maxBounds). */
export function inRegion(lat: number, lng: number): boolean {
  return lat >= 15 && lat <= 23 && lng >= 68 && lng <= 78;
}

export function gpsEvidence(accuracyM: number): string {
  return `On-site GPS fix ±${clampAccuracy(accuracyM)} m`;
}
