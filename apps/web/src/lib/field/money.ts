/**
 * Whole-rupee prices for configurations (owner request 2026-12-16: "1BHK - 1,10,00,000 builder asking &
 * 1,01,00,000 sellable"). Pure; shared by the web forms and the offline sync.
 */

export const MAX_PRICE_INR = 100_000_000_000; // ₹10,000 Cr

/**
 * Parses a price typed by staff: "1,10,00,000", "11000000", "₹ 1.1 Cr", "1.10cr", "110 L", "110 lakh", "95 lakhs".
 * Returns whole rupees, null for an empty value, or NaN when it is not a price.
 */
export function parseRupees(raw: unknown): number | null {
  const s = String(raw ?? "").trim().toLowerCase().replace(/₹|rs\.?|inr/g, "").replace(/\s+/g, " ").trim();
  if (!s) return null;
  const m = /^([\d,]*\.?\d+)\s*(cr|crore|crores|l|lac|lacs|lakh|lakhs|k)?$/.exec(s);
  if (!m) return NaN;
  const digits = m[1].replace(/,/g, "");
  if (!/^\d*\.?\d+$/.test(digits)) return NaN;
  const n = Number(digits);
  const mult = !m[2] ? 1 : m[2].startsWith("c") ? 10_000_000 : m[2] === "k" ? 1_000 : 100_000;
  if (!m[2] && digits.includes(".")) return NaN; // "1.5" alone is ambiguous: write 1.5 Cr or 150000
  const v = Math.round(n * mult);
  return Number.isSafeInteger(v) ? v : NaN;
}

/** 11000000 → "1,10,00,000" (Indian digit grouping). */
export function formatRupees(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(Number(n))) return "";
  return Math.round(Number(n)).toLocaleString("en-IN");
}

/** Error text for an asking / sellable pair, or null when valid. */
export function checkPrices(asking: number | null, sellable: number | null): string | null {
  for (const [v, name] of [[asking, "Builder asking price"], [sellable, "Sellable price"]] as const) {
    if (v == null) continue;
    if (!Number.isSafeInteger(v) || v < 1 || v > MAX_PRICE_INR) return `${name}: enter whole rupees, e.g. 1,10,00,000 or 1.1 Cr.`;
  }
  if (sellable != null && asking == null) return "Enter the builder asking price before a sellable price.";
  return null;
}
