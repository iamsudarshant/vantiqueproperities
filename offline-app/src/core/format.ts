/**
 * Money and date formatting. Pure (no DOM), unit-tested in tests/format.test.ts.
 * Money is whole rupees (integers), as in the sync contract: 11000000 = ₹1,10,00,000.
 */

export const MAX_PRICE = 100_000_000_000; // 10^11, the server's upper bound

/** Indian digit grouping: 11000000 → "1,10,00,000" (last three digits, then pairs). Deterministic, no ICU needed. */
export function groupIndian(n: number | bigint | string): string {
  const s = String(n).replace(/^0+(?=\d)/, "");
  if (!/^\d+$/.test(s)) return "";
  if (s.length <= 3) return s;
  const head = s.slice(0, -3);
  const tail = s.slice(-3);
  return `${head.replace(/\B(?=(\d{2})+$)/g, ",")},${tail}`;
}

/** Live formatting for a price input: keeps digits only and groups them. "11000000" → "1,10,00,000". */
export function formatRupeeInput(raw: string): string {
  const digits = raw.replace(/\D/g, "").replace(/^0+(?=\d)/, "").slice(0, 12);
  return digits ? groupIndian(digits) : "";
}

export type ParsedPrice = { ok: true; value: number | null } | { ok: false; reason: string };

/**
 * Parses a whole-rupee price typed by a person: "1,10,00,000", "₹ 11000000", " 1 10 00 000 ".
 * Empty → null. Rejects decimals, letters ("1.1 Cr" must be typed as digits), zero and values over 10^11.
 */
export function parseRupees(raw: string): ParsedPrice {
  const s = raw.replace(/[₹,\s]/g, "").replace(/^rs\.?/i, "");
  if (!s) return { ok: true, value: null };
  if (!/^\d+$/.test(s)) return { ok: false, reason: "Enter the price in whole rupees using digits only." };
  const v = Number(s);
  if (!Number.isSafeInteger(v) || v < 1) return { ok: false, reason: "Enter a price of at least ₹1." };
  if (v > MAX_PRICE) return { ok: false, reason: "That price is too large (max ₹10,000 crore)." };
  return { ok: true, value: v };
}

/** ₹1.1 Cr, ₹45 L, ₹9,500. Empty for null/0. */
export function inrShort(n: number | null | undefined): string {
  if (n == null || !(n > 0)) return "";
  if (n >= 1e7) return `₹${(n / 1e7).toFixed(n >= 1e8 ? 0 : 2).replace(/\.?0+$/, "")} Cr`;
  if (n >= 1e5) return `₹${(n / 1e5).toFixed(1).replace(/\.0$/, "")} L`;
  return `₹${groupIndian(Math.round(n))}`;
}

/** ₹1,10,00,000 (full, grouped). */
export function inrFull(n: number | null | undefined): string {
  return n == null ? "" : `₹${groupIndian(Math.round(n))}`;
}

/** "2 min ago", "3 h ago", "just now", or a date. */
export function ago(t: number | null, now: number): string {
  if (!t) return "never";
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 45) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86_400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86_400)} d ago`;
}

/** True for a real calendar date written YYYY-MM-DD. */
export function isIsoDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/** `<input type="datetime-local">` value (local time) → ISO UTC, or null. */
export function localDateTimeToIso(v: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(v)) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().replace(/\.\d{3}Z$/, "Z");
}
