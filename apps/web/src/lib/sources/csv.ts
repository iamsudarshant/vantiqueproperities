/**
 * Pure CSV and value parsing shared by the source importers (litigation, licensed listing feed, ready reckoner).
 */
import { parse } from "csv-parse/sync";

export const MAX_IMPORT_BYTES = 10 * 1024 * 1024;
export const MAX_IMPORT_ROWS = 20_000;

export type CsvRecord = Record<string, string>;

/** Header → snake_case key ("Case No." → "case_no"). */
export function headerKey(h: string): string {
  return h.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
}

/**
 * Parse CSV text into records keyed by normalised headers. Throws a readable error on malformed CSV,
 * no rows, too many rows, or missing required columns. `aliases` maps alternative header keys to canonical ones.
 */
export function parseCsvRecords(text: string, required: string[], aliases: Record<string, string> = {}): { header: string[]; rows: CsvRecord[] } {
  let raw: string[][];
  try {
    raw = parse(text, { bom: true, skip_empty_lines: true, relax_column_count: true, trim: true }) as string[][];
  } catch (e) {
    throw new Error(`Not a valid CSV file: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (raw.length < 2) throw new Error("The file has no data rows.");
  if (raw.length - 1 > MAX_IMPORT_ROWS) throw new Error(`Too many rows (${raw.length - 1}); the limit is ${MAX_IMPORT_ROWS} per file.`);
  const header = raw[0].map((h) => {
    const k = headerKey(h);
    return aliases[k] ?? k;
  });
  const missing = required.filter((c) => !header.includes(c));
  if (missing.length) throw new Error(`Missing required column(s): ${missing.join(", ")}. Found: ${header.join(", ") || "none"}.`);
  const rows = raw.slice(1).map((cells) => {
    const r: CsvRecord = {};
    header.forEach((h, i) => {
      if (h) r[h] = (cells[i] ?? "").trim();
    });
    return r;
  });
  return { header, rows };
}

const pad = (n: number) => String(n).padStart(2, "0");

function validYmd(y: number, m: number, d: number): string | null {
  if (y < 1950 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${pad(m)}-${pad(d)}`;
}

/**
 * Parse a date: YYYY-MM-DD, or Indian day-first DD/MM/YYYY, DD-MM-YYYY, DD.MM.YYYY.
 * Empty → null. Unparseable → undefined (caller reports the row).
 */
export function parseDate(s: string | null | undefined): string | null | undefined {
  const v = (s ?? "").trim();
  if (!v) return null;
  let m = v.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (m) return validYmd(+m[1], +m[2], +m[3]) ?? undefined;
  m = v.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
  if (m) return validYmd(+m[3], +m[2], +m[1]) ?? undefined;
  return undefined;
}

const MONTHS: Record<string, number> = { JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6, JUL: 7, AUG: 8, SEP: 9, OCT: 10, NOV: 11, DEC: 12 };

/** Parse a possession claim into a month "YYYY-MM": "Dec 2027", "12/2027", "2027-12", "2027-12-31", "31/12/2027". */
export function parseMonth(s: string | null | undefined): string | null {
  const v = (s ?? "").trim().toUpperCase();
  if (!v) return null;
  const d = parseDate(v);
  if (d) return d.slice(0, 7);
  let m = v.match(/^([A-Z]{3,9})[\s,'-]*(\d{4})$/);
  if (m && MONTHS[m[1].slice(0, 3)]) return `${m[2]}-${pad(MONTHS[m[1].slice(0, 3)])}`;
  m = v.match(/^(\d{1,2})[/.-](\d{4})$/);
  if (m && +m[1] >= 1 && +m[1] <= 12) return `${m[2]}-${pad(+m[1])}`;
  m = v.match(/^(\d{4})-(\d{1,2})$/);
  if (m && +m[2] >= 1 && +m[2] <= 12) return `${m[1]}-${pad(+m[2])}`;
  return null;
}

/** Non-negative number ("₹1,25,00,000", "1250.5"). Empty → null; invalid → undefined. */
export function parseNumber(s: string | null | undefined): number | null | undefined {
  const v = (s ?? "").replace(/[₹,\s]|INR|Rs\.?/gi, "");
  if (!v) return null;
  if (!/^\d+(\.\d+)?$/.test(v)) return undefined;
  return Number(v);
}

/** http(s) URL of at most `max` characters, or null when empty; undefined when invalid. */
export function parseHttpUrl(s: string | null | undefined, max = 1000): string | null | undefined {
  const v = (s ?? "").trim();
  if (!v) return null;
  if (v.length > max) return undefined;
  try {
    const u = new URL(v);
    return u.protocol === "http:" || u.protocol === "https:" ? u.toString() : undefined;
  } catch {
    return undefined;
  }
}

/** MahaRERA registration number (P + 11 digits, or P[RMCP] + 13 digits), upper-cased; null if empty, undefined if invalid. */
export function parseReraId(s: string | null | undefined): string | null | undefined {
  const v = (s ?? "").trim().toUpperCase().replace(/\s+/g, "");
  if (!v) return null;
  return /^P(\d{11}|[RMCP]\d{13})$/.test(v) ? v : undefined;
}

/** Split a list cell ("Gym | Pool; Clubhouse") into trimmed, de-duplicated items (max 60, each ≤ 80 chars). */
export function splitList(s: string | null | undefined): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of (s ?? "").split(/[|;\n]/)) {
    const t = part.trim().replace(/\s+/g, " ").slice(0, 80);
    if (t && !seen.has(t.toLowerCase())) {
      seen.add(t.toLowerCase());
      out.push(t);
    }
    if (out.length >= 60) break;
  }
  return out;
}

/** Collapse whitespace and cap length; null when empty. */
export function cleanText(s: string | null | undefined, max: number): string | null {
  const v = (s ?? "").replace(/\s+/g, " ").trim();
  return v ? v.slice(0, max) : null;
}
