/**
 * Parsers for the three public IBBI list pages (pure; unit-tested in ibbi-parse.test.ts).
 *
 *   ibbi_public_announcements  https://ibbi.gov.in/public-announcement?limit=100&page=N
 *   ibbi_claims                https://ibbi.gov.in/claims/claim-process?limit=100&page=N
 *   ibbi_nclt_orders           https://ibbi.gov.in/orders/nclt?limit=100&page=N
 *
 * Rules: only what the row prints is kept, never invented. HTML comments are dropped first (the announcement
 * table hides the debtor's address in a comment). Names of individuals (insolvency professionals, applicants
 * who are persons, personal guarantors) are not kept.
 */
import { createHash } from "node:crypto";
import { inferPromoterType, normalisePromoterName } from "@/lib/entities/normalise";

export const IBBI_PARSER_VERSION = "2026-11-17.1";
export const IBBI_ORIGIN = "https://ibbi.gov.in";

export type IbbiSource = "ibbi_public_announcements" | "ibbi_claims" | "ibbi_nclt_orders";
export const IBBI_SOURCES: readonly IbbiSource[] = ["ibbi_public_announcements", "ibbi_claims", "ibbi_nclt_orders"];

export const IBBI_LIST_PATH: Record<IbbiSource, string> = {
  ibbi_public_announcements: "/public-announcement",
  ibbi_claims: "/claims/claim-process",
  ibbi_nclt_orders: "/orders/nclt",
};

/** Page URL. Announcements are sorted oldest-first so pages stay stable while new entries arrive during a crawl. */
export function ibbiListUrl(source: IbbiSource, page: number): string {
  const q = new URLSearchParams();
  if (source === "ibbi_public_announcements") {
    q.set("sort", "FLD_PA_ANNOUNCE_DATE");
    q.set("direction", "asc");
  }
  q.set("limit", "100");
  if (page > 1) q.set("page", String(page));
  return `${IBBI_ORIGIN}${IBBI_LIST_PATH[source]}?${q.toString()}`;
}

export type LegalRecord = {
  source: IbbiSource;
  recordKey: string;
  forum: "ibbi" | "nclt";
  caseType: string;
  caseNo: string | null;
  subjectName: string;
  nameKey: string;
  cin: string | null;
  applicant: string | null;
  recordDate: string | null;
  lastDate: string | null;
  statusText: string | null;
  documentUrl: string | null;
  listUrl: string;
};

export type ParsedPage = { records: LegalRecord[]; skipped: { reason: string; text: string }[]; lastPage: number | null; rowCount: number };

/* ---------------------------------------------------------------- helpers */

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'" };

export function decodeEntities(s: string): string {
  return s
    .replace(/&#(\d+);/g, (_m, d: string) => String.fromCodePoint(Number(d)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&([a-z0-9#]+);/gi, (m, k: string) => ENTITIES[k.toLowerCase()] ?? m);
}

/** Visible text of an HTML fragment, whitespace collapsed. */
export function cellText(html: string): string {
  return decodeEntities(html.replace(/<!--[\s\S]*?-->/g, " ").replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
}

export const sha1 = (s: string) => createHash("sha1").update(s).digest("hex");

function stripComments(html: string): string {
  return html.replace(/<!--[\s\S]*?-->/g, "");
}

function tbodyRows(html: string): string[][] {
  const body = /<tbody[^>]*>([\s\S]*?)<\/tbody>/i.exec(html)?.[1] ?? "";
  const rows: string[][] = [];
  for (const m of body.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const cells = [...m[1].matchAll(/<td[^>]*>([\s\S]*?)(?=<td[^>]*>|$)/gi)].map((c) => c[1].replace(/<\/td>\s*$/i, ""));
    if (cells.length) rows.push(cells);
  }
  return rows;
}

/** Highest page number linked from the pager, or null. */
export function lastPageOf(html: string): number | null {
  let max: number | null = null;
  for (const m of html.matchAll(/[?&](?:amp;)?page=(\d{1,5})/g)) {
    const n = Number(m[1]);
    if (max == null || n > max) max = n;
  }
  return max;
}

function absUrl(href: string | null | undefined): string | null {
  if (!href) return null;
  const h = decodeEntities(href.trim());
  try {
    const u = new URL(h, IBBI_ORIGIN);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    if (!/(^|\.)ibbi\.gov\.in$/i.test(u.hostname)) return null;
    u.pathname = u.pathname.replace(/\/{2,}/g, "/");
    return u.toString();
  } catch {
    return null;
  }
}

/** "12-11-2026" or "12/11/2026" → "2026-11-12"; "06 Nov, 2026" → "2026-11-06". Impossible dates → null. */
export function parseIbbiDate(s: string | null | undefined): string | null {
  const t = (s ?? "").trim();
  let y: number, mo: number, d: number;
  let m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(t);
  if (m) {
    [d, mo, y] = [Number(m[1]), Number(m[2]), Number(m[3])];
  } else {
    m = /^(\d{1,2})\s+([A-Za-z]{3})[a-z]*,?\s+(\d{4})$/.exec(t);
    if (!m) return null;
    const idx = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"].indexOf(m[2].toLowerCase());
    if (idx < 0) return null;
    [d, mo, y] = [Number(m[1]), idx + 1, Number(m[3])];
  }
  if (y < 2016 || y > 2100 || mo < 1 || mo > 12 || d < 1) return null;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCMonth() !== mo - 1) return null;
  return dt.toISOString().slice(0, 10);
}

const CIN_EXACT = /^(?:[LU]\d{5}[A-Z]{2}\d{4}[A-Z]{3}\d{6}|[A-Z]{3}-\d{4})$/;
const CIN_IN_TEXT = /\b([LU]\d{5}[A-Z]{2}\d{4}[A-Z]{3}\d{6}|[A-Z]{3}-\d{4})\b/;

/** A registered-entity name (company or LLP) - the only kind of debtor name we keep and match. */
export function isRegisteredEntityName(name: string): boolean {
  const t = inferPromoterType(normalisePromoterName(name).name);
  return t === "company" || t === "llp";
}

function orgOrNull(name: string): string | null {
  const n = name.replace(/^M\/S\.?\s*/i, "").trim();
  if (!n) return null;
  const norm = normalisePromoterName(n).name;
  // Keep organisations only: a company/LLP suffix, or a bank / financial / government body.
  if (isRegisteredEntityName(n) || /\b(BANK|FINANCE|FINANCIAL|CAPITAL|ASSET|RECONSTRUCTION|CORPORATION|AUTHORITY|BOARD|TRUST|LIMITED|LLP|COMPANY)\b/.test(norm)) return n.slice(0, 400);
  return null;
}

function record(
  source: IbbiSource,
  stableId: string,
  fields: Omit<LegalRecord, "source" | "recordKey" | "nameKey">,
): LegalRecord {
  return { source, recordKey: sha1(`${source}|${stableId}`), nameKey: normalisePromoterName(fields.subjectName).key, ...fields };
}

/* ---------------------------------------------------------------- public announcements */

const PA_TYPES: [RegExp, string][] = [
  [/Corporate Insolvency Resolution/i, "CIRP"],
  [/Voluntary Liquidation/i, "Voluntary liquidation"],
  [/Liquidation/i, "Liquidation"],
  [/Pre-?pack/i, "Pre-pack insolvency"],
  [/Fast[- ]?track/i, "Fast-track CIRP"],
];

export function paCaseType(typeText: string): string {
  for (const [re, label] of PA_TYPES) if (re.test(typeText)) return label;
  return typeText.replace(/^Public Announcement (?:of|for)\s+/i, "").slice(0, 120) || "Public announcement";
}

/** Columns: type, date of announcement, last date of submission, corporate debtor, applicant, IP, document, remarks. */
export function parsePublicAnnouncements(html: string, listUrl: string): ParsedPage {
  const clean = stripComments(html);
  const out: ParsedPage = { records: [], skipped: [], lastPage: lastPageOf(html), rowCount: 0 };
  for (const cells of tbodyRows(clean)) {
    if (cells.length < 7) continue;
    out.rowCount++;
    const typeText = cellText(cells[0]);
    const debtor = cellText(cells[3]);
    if (!debtor || !typeText) {
      out.skipped.push({ reason: "missing type or debtor", text: cellText(cells.join(" ")).slice(0, 200) });
      continue;
    }
    if (!isRegisteredEntityName(debtor)) {
      out.skipped.push({ reason: "debtor is not a company/LLP name", text: debtor.slice(0, 200) });
      continue;
    }
    const doc = absUrl(/href=["']?([^"'\s>]+)/i.exec(cells[6])?.[1]);
    const date = parseIbbiDate(cellText(cells[1]));
    const caseType = paCaseType(typeText);
    out.records.push(
      record("ibbi_public_announcements", doc ?? `${date}|${debtor}|${typeText}`, {
        forum: "ibbi",
        caseType: `${caseType} public announcement`,
        caseNo: null,
        subjectName: debtor.slice(0, 400),
        cin: CIN_IN_TEXT.exec(debtor)?.[1] ?? null,
        applicant: orgOrNull(cellText(cells[4])),
        recordDate: date,
        lastDate: parseIbbiDate(cellText(cells[2])),
        statusText: caseType,
        documentUrl: doc,
        listUrl,
      }),
    );
  }
  return out;
}

/* ---------------------------------------------------------------- claims list */

/** Columns: corporate debtor (link /claims/version-details/<CIN>), IRP/RP/liquidator, under process, latest claim date, details link. */
export function parseClaims(html: string, listUrl: string, today = new Date()): ParsedPage {
  const clean = stripComments(html);
  const out: ParsedPage = { records: [], skipped: [], lastPage: lastPageOf(html), rowCount: 0 };
  const maxDate = new Date(today.getTime() + 2 * 86_400_000).toISOString().slice(0, 10);
  for (const cells of tbodyRows(clean)) {
    if (cells.length < 4) continue;
    out.rowCount++;
    const debtor = cellText(cells[0]);
    const cinHref = /version-details\/([A-Z0-9-]+)/i.exec(cells[0])?.[1]?.toUpperCase() ?? null;
    // LLPINs appear both as "AAC-4706" and "AAC4706" in the links; store the canonical hyphenated form.
    const llp = cinHref ? /^([A-Z]{3})-?(\d{4})$/.exec(cinHref) : null;
    const cin = llp ? `${llp[1]}-${llp[2]}` : cinHref && CIN_EXACT.test(cinHref) ? cinHref : null;
    const detail = /front-claim-details\/(\d+)/i.exec(cells.join(" "))?.[1] ?? null;
    if (!debtor) continue;
    if (!isRegisteredEntityName(debtor) && !cin) {
      out.skipped.push({ reason: "debtor is not a company/LLP name", text: debtor.slice(0, 200) });
      continue;
    }
    const process = cellText(cells[2]).slice(0, 80);
    let date = parseIbbiDate(cellText(cells[3]));
    if (date && date > maxDate) date = null; // the list contains impossible future dates (e.g. 2062); never shown
    // The CIN page names the debtor and CIN; the claim-details page leaves the name blank.
    const docUrl = cin && cinHref ? `${IBBI_ORIGIN}/claims/version-details/${cinHref}` : detail ? `${IBBI_ORIGIN}/claims/front-claim-details/${detail}` : null;
    out.records.push(
      record("ibbi_claims", detail ?? cin ?? debtor, {
        forum: "ibbi",
        caseType: process ? `Listed as under ${process} (IBBI claims list)` : "Listed on IBBI claims list",
        caseNo: null,
        subjectName: debtor.slice(0, 400),
        cin,
        applicant: null,
        recordDate: date,
        lastDate: null,
        statusText: process || null,
        documentUrl: docUrl,
        listUrl,
      }),
    );
  }
  return out;
}

/* ---------------------------------------------------------------- NCLT orders (IBBI mirror) */

/**
 * Subject → { orderType, debtor, caseNo }. Accepted shapes only:
 *   "In the matter of <DEBTOR> [<case>]"
 *   "<Order type> - <DEBTOR> [<case>]"
 * Rejected: "X vs. Y" (usually a personal guarantor: a person's name), and a debtor that is not a company/LLP name.
 */
export function parseOrderSubject(subject: string): { orderType: string | null; debtor: string; caseNo: string | null } | { reject: string } {
  const s = subject.replace(/\s+/g, " ").trim();
  const bracket = /\[([^\]]*)\]?\s*$/.exec(s);
  const caseNo = bracket ? bracket[1].trim().replace(/\s+/g, " ") || null : null;
  const head = (bracket ? s.slice(0, bracket.index) : s).trim().replace(/[,;:\s]+$/, "");
  let orderType: string | null = null;
  let debtor: string;
  const im = /^in the matter of\s+(.+)$/i.exec(head);
  if (im) debtor = im[1];
  else {
    const dm = /^(.{3,80}?)\s+[-–]\s+(.+)$/.exec(head);
    if (!dm) return { reject: "unrecognised subject format" };
    orderType = dm[1].trim();
    debtor = dm[2];
  }
  debtor = debtor.trim().replace(/[,;:\s]+$/, "");
  if (/\bvs?\.?\s|\bversus\b/i.test(` ${debtor} `)) return { reject: "a 'vs.' subject (not a single corporate debtor)" };
  if (!isRegisteredEntityName(debtor)) return { reject: "subject is not a company/LLP name" };
  return { orderType, debtor: debtor.slice(0, 400), caseNo: caseNo && /\d/.test(caseNo) ? caseNo.slice(0, 255) : null };
}

/** Columns: Sr. No., order date, subject (link to PDF), remark (order type). */
export function parseNcltOrders(html: string, listUrl: string): ParsedPage {
  const clean = stripComments(html);
  const out: ParsedPage = { records: [], skipped: [], lastPage: lastPageOf(html), rowCount: 0 };
  for (const cells of tbodyRows(clean)) {
    if (cells.length < 4) continue;
    out.rowCount++;
    const date = parseIbbiDate(cellText(cells[1]));
    const doc = absUrl(/href=["']?([^"'\s>]+)/i.exec(cells[2])?.[1]);
    const subject = cellText(cells[2]).replace(/\(\s*[\d.]+\s*[KMG]B\s*\)\s*$/i, "").trim();
    const remark = cellText(cells[3]).slice(0, 160);
    const parsed = parseOrderSubject(subject);
    if ("reject" in parsed) {
      out.skipped.push({ reason: parsed.reject, text: subject.slice(0, 200) });
      continue;
    }
    const type = remark || parsed.orderType || "NCLT order";
    out.records.push(
      record("ibbi_nclt_orders", doc ?? `${date}|${subject}`, {
        forum: "nclt",
        caseType: `NCLT order: ${type}`.slice(0, 160),
        caseNo: parsed.caseNo,
        subjectName: parsed.debtor,
        cin: null,
        applicant: null,
        recordDate: date,
        lastDate: null,
        statusText: type.slice(0, 200),
        documentUrl: doc,
        listUrl,
      }),
    );
  }
  return out;
}

export function parseIbbiPage(source: IbbiSource, html: string, listUrl: string, today?: Date): ParsedPage {
  if (source === "ibbi_public_announcements") return parsePublicAnnouncements(html, listUrl);
  if (source === "ibbi_claims") return parseClaims(html, listUrl, today);
  return parseNcltOrders(html, listUrl);
}
