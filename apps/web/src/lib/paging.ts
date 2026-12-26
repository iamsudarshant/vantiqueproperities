/** Largest page number accepted from a URL; beyond it OFFSET would overflow/ be meaningless. */
export const MAX_PAGE = 10_000;

/**
 * `?page=` → integer 1…MAX_PAGE. Anything else (missing, "abc", "1.5", "1e20", negative) → 1 or the cap.
 * Regression: `Math.max(1, Number(p) || 1)` let "1e20" / "1.01" through, which produced an invalid
 * LIMIT/OFFSET and a 500.
 */
export function pageParam(raw: unknown, max = MAX_PAGE): number {
  const s = Array.isArray(raw) ? raw[0] : raw;
  if (typeof s !== "string" && typeof s !== "number") return 1;
  const n = Math.floor(Number(s));
  if (!Number.isFinite(n) || n < 1) return 1;
  return Math.min(n, max);
}
