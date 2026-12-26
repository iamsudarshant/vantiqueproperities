/**
 * Decision rule for the owner-approved bulk apply of pending candidates (pure, unit-tested; see
 * scripts/geoverify-apply-pending.ts and docs/GEOVERIFY.md).
 */
export type PendingCand = { id: number; lat: number; lng: number; score: number; evidence: Record<string, unknown> };

export const MARGIN = 0.15;
export const MERGE_M = 250;

type Geo = { boundary?: { insideDistrict?: boolean | null; insideLocal?: boolean | null; pincode?: { status?: string } } };

/** Why a candidate may never be applied automatically (null = eligible on safety grounds). */
export function unsafeReason(c: PendingCand): string | null {
  const e = c.evidence ?? {};
  const guard = typeof e.guard === "string" ? e.guard : "";
  if (/locality/i.test(guard) || e.centroidOnly === true) return "locality/place-name match";
  const b = (e.geoverify as Geo | undefined)?.boundary;
  if (b?.insideDistrict === false) return "outside the registered district";
  if (b?.insideLocal === false) return "outside the registered taluka";
  if (b?.pincode?.status === "inconsistent") return "pincode area contradicted";
  // Older pins-v3 evidence without the geoverify block.
  if (e.insideTaluka === false || e.insideDistrict === false) return "outside the registered taluka/district";
  return null;
}

export function decidePending(
  cands: PendingCand[],
  min: number,
  dist: (aLat: number, aLng: number, bLat: number, bLng: number) => number,
): { apply: PendingCand | null; reason: string } {
  const unsafe = cands.map((c) => unsafeReason(c)).filter((r): r is string => !!r);
  const ok = cands.filter((c) => !unsafeReason(c)).sort((a, b) => b.score - a.score);
  if (!ok.length) return { apply: null, reason: unsafe.length ? `unsafe (${[...new Set(unsafe)].join(", ")})` : "no candidate" };
  const best = ok[0];
  if (best.score < min) return { apply: null, reason: `best score ${best.score} below ${min}` };
  if (ok.length === 1) return { apply: best, reason: "single eligible candidate" };
  if (ok.slice(1).every((c) => dist(best.lat, best.lng, c.lat, c.lng) <= MERGE_M)) return { apply: best, reason: `competing candidates within ${MERGE_M} m: merged` };
  const margin = Math.round((best.score - ok[1].score) * 100) / 100;
  if (margin >= MARGIN) return { apply: best, reason: `best beats runner-up by ${margin}` };
  return { apply: null, reason: `competing locations > ${MERGE_M} m apart, margin ${margin} < ${MARGIN}` };
}
