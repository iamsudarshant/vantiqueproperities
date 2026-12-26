/** Indian-style money: ₹45 L, ₹1.25 Cr. Returns "Unavailable" for null/undefined/<=0. */
export function formatInr(amount: number | null | undefined): string {
  if (amount == null || !Number.isFinite(amount) || amount <= 0) return "Unavailable";
  const CRORE = 10_000_000;
  const LAKH = 100_000;
  const trim = (n: number) => n.toFixed(2).replace(/\.?0+$/, "");
  if (amount >= CRORE) return `₹${trim(amount / CRORE)} Cr`;
  if (amount >= LAKH) return `₹${trim(amount / LAKH)} L`;
  return `₹${Math.round(amount).toLocaleString("en-IN")}`;
}

/** "2027-12-31" -> "Dec 2027". Returns "Unavailable" for empty/invalid input. */
export function formatMonthYear(isoDate: string | null | undefined): string {
  if (!isoDate) return "Unavailable";
  const m = /^(\d{4})-(\d{2})/.exec(isoDate);
  if (!m) return "Unavailable";
  const month = Number(m[2]);
  if (month < 1 || month > 12) return "Unavailable";
  const names = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${names[month - 1]} ${m[1]}`;
}

/**
 * Calendar months between two ISO dates (b - a), ignoring the day - registry completion dates are usually
 * month-ends (Jun 30 → Feb 28 is 8 months). Null if either is missing.
 */
export function monthsBetween(a: string | null | undefined, b: string | null | undefined): number | null {
  if (!a || !b) return null;
  const pa = /^(\d{4})-(\d{2})/.exec(a);
  const pb = /^(\d{4})-(\d{2})/.exec(b);
  if (!pa || !pb) return null;
  return (Number(pb[1]) - Number(pa[1])) * 12 + (Number(pb[2]) - Number(pa[2]));
}

export const RERA_ID_PATTERN = /^P(\d{11}|[RMCP]\d{13})$/;

export function isValidReraId(id: string): boolean {
  return RERA_ID_PATTERN.test(id.trim().toUpperCase());
}

const KEEP_UPPER = new Set(["CHS", "CHSL", "LLP", "PVT", "LTD", "MHADA", "SRA", "CIDCO", "MMRDA", "BMC", "NMMC", "TMC", "KDMC", "II", "III", "IV", "VI", "VII", "VIII", "IX", "XI", "XII", "LLC", "HUF", "MIDC", "IT", "SEZ", "BKC"]);

/**
 * Display form of a registered name: ALL-CAPS names are title-cased (acronyms kept);
 * mixed-case names are left exactly as registered. The registered name is always kept separately.
 */
export function displayName(name: string): string {
  const s = name.trim().replace(/\s+/g, " ");
  if (!/[A-Z]/.test(s) || s !== s.toUpperCase()) return s;
  return s
    .split(" ")
    .map((w) => {
      const core = w.replace(/[^A-Z0-9]/g, "");
      if (KEEP_UPPER.has(core) || /\d/.test(w) && /^[A-Z0-9-]+$/.test(w) && w.length <= 4) return w;
      return w.toLowerCase().replace(/(^|[-/.('&])([a-z])/g, (_, p, c) => p + c.toUpperCase());
    })
    .join(" ");
}

/** "2027-06-30" → "30 Jun 2027" (Indian order); "" / null → "". */
export function formatDay(isoDate: string | null | undefined): string {
  if (!isoDate) return "";
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(isoDate);
  if (!m) return isoDate;
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${Number(m[3])} ${months[Number(m[2]) - 1]} ${m[1]}`;
}
