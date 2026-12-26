/**
 * Pure row validation for the three source imports. Each returns valid rows plus per-row errors (never throws for a
 * bad row; throws only for a bad file: not CSV, no rows, missing columns).
 *
 *  - Litigation CSV (Agent E): forum, case_no, filing_date, parties, status, next_date, source_url, rera_id or
 *    promoter_legal_name (optional: cin, address). Judgment / order text columns are ignored: a link only is stored.
 *  - Licensed listing feed (Agent F): portal, listing_url, rera_no, config_label, carpet_sqft_claimed, price_min,
 *    price_max, price_per_sqft, possession_claimed, amenities.
 *  - Ready reckoner (Agent H): year, district, taluka, village, zone, rate_per_sqm, source_ref.
 */
import { cleanText, parseCsvRecords, parseDate, parseHttpUrl, parseNumber, parseReraId, splitList, type CsvRecord } from "./csv";
import { parseForum, type Forum } from "./litigation-match";

export type RowError = { rowNum: number; error: string };

/* ---------------------------------------------------------------- Litigation */

export type LitigationRow = {
  rowNum: number;
  forum: Forum;
  caseNo: string;
  filingDate: string | null;
  parties: string | null;
  status: string | null;
  nextDate: string | null;
  sourceUrl: string | null;
  reraId: string | null;
  promoterName: string | null;
  cin: string | null;
  address: string | null;
};

const LIT_ALIASES: Record<string, string> = {
  case_number: "case_no", case: "case_no", case_id: "case_no", complaint_no: "case_no",
  date_of_filing: "filing_date", filed_on: "filing_date",
  next_hearing: "next_date", next_hearing_date: "next_date",
  url: "source_url", link: "source_url", case_url: "source_url",
  rera_no: "rera_id", rera_number: "rera_id", registration_no: "rera_id",
  promoter: "promoter_legal_name", promoter_name: "promoter_legal_name", legal_name: "promoter_legal_name", company_name: "promoter_legal_name",
  cin_or_llpin: "cin", llpin: "cin", registered_address: "address",
};
/** Columns that would carry judgment / order text: never stored. */
const TEXT_COLUMNS = new Set(["judgment", "judgment_text", "judgement", "judgement_text", "order", "order_text", "text", "summary", "full_text"]);

const CIN_RE = /^([LU]\d{5}[A-Z]{2}\d{4}[A-Z]{3}\d{6}|[A-Z]{3}-\d{4})$/;

export function prepareLitigationRows(text: string): { rows: LitigationRow[]; errors: RowError[]; ignoredColumns: string[] } {
  const { header, rows: recs } = parseCsvRecords(text, ["forum", "case_no"], LIT_ALIASES);
  if (!header.includes("rera_id") && !header.includes("promoter_legal_name") && !header.includes("cin")) {
    throw new Error("The file needs a rera_id or promoter_legal_name column (or cin) to match cases.");
  }
  const ignoredColumns = header.filter((h) => TEXT_COLUMNS.has(h));
  const rows: LitigationRow[] = [];
  const errors: RowError[] = [];
  const seen = new Set<string>();
  recs.forEach((r: CsvRecord, i) => {
    const rowNum = i + 2;
    const fail = (error: string) => errors.push({ rowNum, error });
    const forum = parseForum(r.forum);
    if (!forum) return fail(`unknown forum "${r.forum ?? ""}"`);
    const caseNo = cleanText(r.case_no, 120);
    if (!caseNo) return fail("case_no is empty");
    const filingDate = parseDate(r.filing_date);
    if (filingDate === undefined) return fail(`filing_date "${r.filing_date}" is not a date (YYYY-MM-DD or DD/MM/YYYY)`);
    const nextDate = parseDate(r.next_date);
    if (nextDate === undefined) return fail(`next_date "${r.next_date}" is not a date (YYYY-MM-DD or DD/MM/YYYY)`);
    const sourceUrl = parseHttpUrl(r.source_url);
    if (sourceUrl === undefined) return fail("source_url must be an http(s) link of at most 1000 characters");
    const reraId = parseReraId(r.rera_id);
    if (reraId === undefined) return fail(`rera_id "${r.rera_id}" is not a MahaRERA registration number`);
    const cinRaw = (r.cin ?? "").trim().toUpperCase();
    if (cinRaw && !CIN_RE.test(cinRaw)) return fail(`cin "${r.cin}" is not a valid CIN or LLPIN`);
    const promoterName = cleanText(r.promoter_legal_name, 300);
    if (!reraId && !promoterName && !cinRaw) return fail("needs a rera_id, promoter_legal_name or cin");
    const key = `${forum}|${caseNo.toUpperCase()}|${reraId ?? ""}|${(promoterName ?? cinRaw).toUpperCase()}`;
    if (seen.has(key)) return fail(`duplicate of an earlier row (${forum} ${caseNo})`);
    seen.add(key);
    const parties = cleanText(r.parties, 1000);
    rows.push({
      rowNum, forum, caseNo, filingDate, nextDate, sourceUrl, reraId, promoterName, parties,
      status: cleanText(r.status, 120), cin: cinRaw || null, address: cleanText(r.address, 600),
    });
  });
  return { rows, errors, ignoredColumns };
}

/* ---------------------------------------------------------------- Licensed listing feed */

export type ListingRow = {
  rowNum: number;
  portal: string;
  listingUrl: string | null;
  reraId: string;
  configLabel: string | null;
  carpetSqftClaimed: number | null;
  priceMin: number | null;
  priceMax: number | null;
  pricePerSqft: number | null;
  possessionClaimed: string | null;
  amenities: string[];
};

const FEED_ALIASES: Record<string, string> = {
  rera_id: "rera_no", rera_number: "rera_no", url: "listing_url", config: "config_label", configuration: "config_label",
  carpet_sqft: "carpet_sqft_claimed", carpet_area_sqft: "carpet_sqft_claimed", possession: "possession_claimed", source: "portal",
};
export const FEED_COLUMNS = ["portal", "listing_url", "rera_no", "config_label", "carpet_sqft_claimed", "price_min", "price_max", "price_per_sqft", "possession_claimed", "amenities"];

/** Validate one listing (feed row or manual entry). Returns the row or an error message. */
export function validateListing(r: CsvRecord, rowNum: number): ListingRow | string {
  const portal = cleanText(r.portal, 80);
  if (!portal) return "portal is empty";
  const reraId = parseReraId(r.rera_no);
  if (!reraId) return `rera_no "${r.rera_no ?? ""}" is missing or not a MahaRERA registration number`;
  const listingUrl = parseHttpUrl(r.listing_url);
  if (listingUrl === undefined) return "listing_url must be an http(s) link";
  const nums: Record<string, number | null> = {};
  for (const k of ["carpet_sqft_claimed", "price_min", "price_max", "price_per_sqft"]) {
    const n = parseNumber(r[k]);
    if (n === undefined) return `${k} "${r[k]}" is not a number`;
    nums[k] = n;
  }
  if (nums.carpet_sqft_claimed != null && (nums.carpet_sqft_claimed < 50 || nums.carpet_sqft_claimed > 50_000)) return "carpet_sqft_claimed must be between 50 and 50,000 sq ft";
  if (nums.price_min != null && nums.price_max != null && nums.price_min > nums.price_max) return "price_min is greater than price_max";
  if (nums.price_per_sqft != null && nums.price_per_sqft > 1_000_000) return "price_per_sqft is implausibly high";
  return {
    rowNum, portal, listingUrl, reraId,
    configLabel: cleanText(r.config_label, 60),
    carpetSqftClaimed: nums.carpet_sqft_claimed,
    priceMin: nums.price_min == null ? null : Math.round(nums.price_min),
    priceMax: nums.price_max == null ? null : Math.round(nums.price_max),
    pricePerSqft: nums.price_per_sqft == null ? null : Math.round(nums.price_per_sqft),
    possessionClaimed: cleanText(r.possession_claimed, 60),
    amenities: splitList(r.amenities),
  };
}

export function prepareListingRows(text: string): { rows: ListingRow[]; errors: RowError[] } {
  const { rows: recs } = parseCsvRecords(text, ["portal", "rera_no"], FEED_ALIASES);
  const rows: ListingRow[] = [];
  const errors: RowError[] = [];
  recs.forEach((r, i) => {
    const v = validateListing(r, i + 2);
    if (typeof v === "string") errors.push({ rowNum: i + 2, error: v });
    else rows.push(v);
  });
  return { rows, errors };
}

/* ---------------------------------------------------------------- Ready reckoner */

export type ReadyReckonerRow = {
  rowNum: number;
  year: number;
  district: string;
  taluka: string | null;
  village: string | null;
  zone: string | null;
  ratePerSqm: number;
  sourceRef: string;
};

const RR_ALIASES: Record<string, string> = { rate: "rate_per_sqm", rate_sqm: "rate_per_sqm", rate_per_sq_m: "rate_per_sqm", source: "source_ref", reference: "source_ref", zone_no: "zone", subzone: "zone" };

export function validateReadyReckoner(r: CsvRecord, rowNum: number, nowYear = new Date().getUTCFullYear()): ReadyReckonerRow | string {
  const year = Number(r.year);
  if (!Number.isInteger(year) || year < 2000 || year > nowYear + 1) return `year "${r.year ?? ""}" must be between 2000 and ${nowYear + 1}`;
  const district = cleanText(r.district, 120);
  if (!district) return "district is empty";
  const rate = parseNumber(r.rate_per_sqm);
  if (rate == null || rate <= 0 || rate > 5_000_000) return `rate_per_sqm "${r.rate_per_sqm ?? ""}" must be a positive number up to 50,00,000 (₹ per sq m)`;
  const village = cleanText(r.village, 160);
  const zone = cleanText(r.zone, 120);
  if (!village && !zone) return "give a village or a zone";
  const sourceRef = cleanText(r.source_ref, 1000);
  if (!sourceRef || sourceRef.length < 5) return "source_ref (the official publication: URL or title, page) is required";
  return { rowNum, year, district, taluka: cleanText(r.taluka, 120), village, zone, ratePerSqm: Math.round(rate), sourceRef };
}

export function prepareReadyReckonerRows(text: string): { rows: ReadyReckonerRow[]; errors: RowError[] } {
  const { rows: recs } = parseCsvRecords(text, ["year", "district", "rate_per_sqm", "source_ref"], RR_ALIASES);
  const rows: ReadyReckonerRow[] = [];
  const errors: RowError[] = [];
  recs.forEach((r, i) => {
    const v = validateReadyReckoner(r, i + 2);
    if (typeof v === "string") errors.push({ rowNum: i + 2, error: v });
    else rows.push(v);
  });
  return { rows, errors };
}
