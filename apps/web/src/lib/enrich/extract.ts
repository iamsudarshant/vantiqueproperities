/**
 * Pure fact extraction from one HTML page of an official developer website. No I/O.
 *
 * Reads only FACTS, each with the exact excerpt it came from (for the editor; never published as text):
 *  - schema.org JSON-LD: Residence / ApartmentComplex / Apartment / SingleFamilyResidence / House /
 *    RealEstateListing / Product with PostalAddress, GeoCoordinates and Offer / AggregateOffer.
 *  - Visible text: RERA registration IDs, "N BHK" configurations with CARPET area in sq ft, and prices
 *    written in ₹ lakh / crore.
 * Marketing copy, descriptions and images are ignored.
 */

export type ConfigurationValue = {
  label: string; // "2 BHK"
  bedrooms: number;
  carpetSqftMin: number | null;
  carpetSqftMax: number | null;
  priceMinInr: number | null;
  priceMaxInr: number | null;
};
export type PriceValue = { priceMinInr: number; priceMaxInr: number | null };
export type AddressValue = { address: string; postalCode: string | null };
export type LocationValue = { lat: number; lng: number };

export type ExtractedFact =
  | { kind: "configuration"; value: ConfigurationValue; evidence: string; via: "text" }
  | { kind: "price"; value: PriceValue; evidence: string; via: "text" | "jsonld" }
  | { kind: "address"; value: AddressValue; evidence: string; via: "jsonld" }
  | { kind: "location"; value: LocationValue; evidence: string; via: "jsonld" };

export type PageExtract = {
  url: string;
  /** RERA IDs seen anywhere on the page (visible text or JSON-LD), upper-case, de-duplicated. */
  reraIds: string[];
  /** RERA ID → exact excerpt where it appears (visible text, or the JSON-LD excerpt). */
  reraEvidence: Record<string, string>;
  /** Candidate project names: JSON-LD names, og:title, <h1>, <title> (first segment). */
  names: string[];
  facts: ExtractedFact[];
};

const LAKH = 100_000;
const CRORE = 10_000_000;
export const PRICE_MIN_INR = 5 * LAKH; // below ₹5 L is not a home price
export const PRICE_MAX_INR = 500 * CRORE;
const CARPET_MIN = 150;
const CARPET_MAX = 15_000;
const MMR_BOUNDS = { lat: [18.0, 20.5], lng: [72.0, 74.0] } as const;

/* ---------------------------------------------------------------------------------------------- */
/* HTML → text                                                                                     */
/* ---------------------------------------------------------------------------------------------- */

const NAMED: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "–", rsquo: "’", lsquo: "‘",
  rdquo: "”", ldquo: "“", hellip: "…", times: "×", sup2: "²", rupee: "₹", inr: "₹", bull: "•", middot: "·",
};

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return m;
      return String.fromCodePoint(code);
    }
    return NAMED[e.toLowerCase()] ?? m;
  });
}

/** Visible text: scripts/styles removed, block elements become line breaks, table cells " | ". */
export function htmlToText(html: string): string {
  const t = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|template|svg|iframe|head)\b[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<(?:br|hr)\b[^>]*>/gi, "\n")
    .replace(/<\/(?:td|th)\s*>/gi, " | ")
    .replace(/<\/?(?:p|div|li|ul|ol|tr|table|thead|tbody|section|article|header|footer|h[1-6]|dt|dd|dl|figure|figcaption|main|aside|nav|form|label|option|select|button|blockquote)\b[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " ");
  return decodeEntities(t)
    .split("\n")
    .map((l) => l.replace(/[\s ]+/g, " ").trim())
    .filter(Boolean)
    .join("\n");
}

function stripTags(s: string): string {
  return decodeEntities(s.replace(/<[^>]+>/g, " ")).replace(/[\s ]+/g, " ").trim();
}

/* ---------------------------------------------------------------------------------------------- */
/* RERA IDs                                                                                         */
/* ---------------------------------------------------------------------------------------------- */

const RERA_RE = /(?<![A-Z0-9])P(?:[RMCP]\d{13}|\d{11})(?![0-9])/g;

export function findReraIds(text: string): string[] {
  return [...new Set((text.toUpperCase().match(RERA_RE) ?? []))];
}

/* ---------------------------------------------------------------------------------------------- */
/* Prices                                                                                           */
/* ---------------------------------------------------------------------------------------------- */

function unitMultiplier(u: string | undefined): number | null {
  if (!u) return null;
  const s = u.toLowerCase().replace(/\.$/, "");
  if (/^(?:l|lac|lacs|lakh|lakhs)$/.test(s)) return LAKH;
  if (/^(?:cr|crs|crore|crores)$/.test(s)) return CRORE;
  return null;
}

const UNIT = "(lakhs?|lacs?|l|crores?|crs?)";
const CUR = "(?:₹|\\bRs\\.?|\\bINR)";
const NUM = "(\\d{1,4}(?:\\.\\d{1,2})?)";
const PRICE_RE = new RegExp(
  `${CUR}\\s*${NUM}\\s*(?:${UNIT}\\.?(?![a-z]))?\\s*(?:(?:-|–|—|to)\\s*(?:${CUR})?\\s*${NUM}\\s*${UNIT}\\.?(?![a-z]))?`,
  "gi",
);

export type PriceMatch = { min: number; max: number | null; index: number; length: number; text: string };

/** "₹ 1.25 Cr", "Rs. 85 Lakh onwards", "₹ 95 L - 1.2 Cr", "INR 2.1 to 2.6 Crore". A unit is required. */
export function findPrices(text: string): PriceMatch[] {
  const out: PriceMatch[] = [];
  PRICE_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = PRICE_RE.exec(text))) {
    const [whole, a, ua, b, ub] = m;
    const mulB = unitMultiplier(ub);
    const mulA = unitMultiplier(ua) ?? (b ? mulB : null);
    if (mulA == null) continue;
    const min = Math.round(Number(a) * mulA);
    const max = b && mulB != null ? Math.round(Number(b) * mulB) : null;
    if (min < PRICE_MIN_INR || min > PRICE_MAX_INR) continue;
    if (max != null && (max < min || max > PRICE_MAX_INR)) continue;
    out.push({ min, max: max === min ? null : max, index: m.index, length: whole.trimEnd().length, text: whole.trim() });
  }
  return out;
}

/* ---------------------------------------------------------------------------------------------- */
/* Configurations                                                                                   */
/* ---------------------------------------------------------------------------------------------- */

const BHK_RE = /(?<![\d.])(\d(?:\.5)?)\s*-?\s*(?:BHK|B\.H\.K\.?)(?![a-z])/gi;
const AREA_RE = /(?<![\d.,])(\d{1,2},\d{3}|\d{3,5})(?:\.\d+)?\s*(?:(?:-|–|to)\s*(\d{1,2},\d{3}|\d{3,5})(?:\.\d+)?\s*)?(?:sq\.?\s*-?\s*ft\.?|sqft|sft|sq\.?\s*feet|square\s*feet)(?![a-z])/i;
const WINDOW = 160;

function snippet(text: string, from: number, to: number): string {
  return text.slice(Math.max(0, from), Math.min(text.length, to)).replace(/\s*\n\s*/g, " | ").trim().slice(0, 300);
}

export function findConfigurations(text: string): Array<{ value: ConfigurationValue; evidence: string; priceSpans: [number, number][] }> {
  const matches = [...text.matchAll(BHK_RE)];
  const out: Array<{ value: ConfigurationValue; evidence: string; priceSpans: [number, number][] }> = [];
  for (let i = 0; i < matches.length; i++) {
    const m = matches[i];
    const start = m.index!;
    const bedrooms = Number(m[1]);
    if (!(bedrooms >= 1 && bedrooms <= 8)) continue;
    const label = `${m[1]} BHK`;
    // "2 & 3 BHK", "2, 3 BHK", "2/3 BHK": a list of offered types, not one configuration with an area.
    const before = text.slice(Math.max(0, start - 12), start);
    const listMatch = /(\d(?:\.5)?)\s*(?:&|,|\/|and)\s*(?:\d(?:\.5)?\s*(?:&|,|\/|and)\s*)*$/i.exec(before);
    if (listMatch) {
      const ev = snippet(text, start - 12 + listMatch.index, start + m[0].length);
      const nums = [...ev.matchAll(/\d(?:\.5)?(?=\s*(?:&|,|\/|and|-?\s*BHK))/gi)].map((x) => Number(x[0]));
      for (const n of new Set(nums)) {
        if (n >= 1 && n <= 8 && !out.some((o) => o.value.bedrooms === n && o.value.carpetSqftMin == null && o.value.priceMinInr == null && o.evidence === ev)) {
          out.push({ value: { label: `${n} BHK`, bedrooms: n, carpetSqftMin: null, carpetSqftMax: null, priceMinInr: null, priceMaxInr: null }, evidence: ev, priceSpans: [] });
        }
      }
      continue;
    }
    // Window: up to the next BHK mention or WINDOW chars.
    const nextStart = i + 1 < matches.length ? matches[i + 1].index! : text.length;
    const end = Math.min(nextStart, start + WINDOW);
    const win = text.slice(start, end);
    let carpetMin: number | null = null;
    let carpetMax: number | null = null;
    // Only CARPET area is stored: built-up / saleable areas are different measures.
    if (/carpet/i.test(win)) {
      const a = AREA_RE.exec(win);
      if (a) {
        const lo = Number(a[1].replace(/,/g, ""));
        const hi = a[2] ? Number(a[2].replace(/,/g, "")) : null;
        if (lo >= CARPET_MIN && lo <= CARPET_MAX && (hi == null || (hi >= lo && hi <= CARPET_MAX))) {
          carpetMin = lo;
          carpetMax = hi;
        }
      }
    }
    const prices = findPrices(win);
    const p = prices[0];
    const priceSpans: [number, number][] = p ? [[start + p.index, start + p.index + p.length]] : [];
    let evEnd = start + m[0].length;
    if (carpetMin != null) {
      const a = AREA_RE.exec(win)!;
      evEnd = Math.max(evEnd, start + a.index + a[0].length);
    }
    if (p) evEnd = Math.max(evEnd, start + p.index + p.length);
    out.push({
      value: { label, bedrooms, carpetSqftMin: carpetMin, carpetSqftMax: carpetMax, priceMinInr: p?.min ?? null, priceMaxInr: p?.max ?? null },
      evidence: snippet(text, start, evEnd),
      priceSpans,
    });
  }
  return out;
}

/* ---------------------------------------------------------------------------------------------- */
/* JSON-LD                                                                                          */
/* ---------------------------------------------------------------------------------------------- */

type Json = string | number | boolean | null | Json[] | { [k: string]: Json };
type Obj = { [k: string]: Json };

const PROJECT_TYPES = new Set(["residence", "apartmentcomplex", "apartment", "singlefamilyresidence", "house", "realestatelisting", "product", "gatedresidencecommunity"]);
const ADDRESS_TYPES = new Set(["residence", "apartmentcomplex", "apartment", "singlefamilyresidence", "house", "realestatelisting", "gatedresidencecommunity"]);

function typesOf(o: Obj): string[] {
  const t = o["@type"];
  const arr = Array.isArray(t) ? t : t == null ? [] : [t];
  return arr.filter((x): x is string => typeof x === "string").map((x) => x.replace(/^.*[/#:]/, "").toLowerCase());
}

function isObj(v: Json | undefined): v is Obj {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

export function parseJsonLdBlocks(html: string): Json[] {
  const out: Json[] = [];
  const re = /<script\b[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script\s*>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    const raw = m[1].trim().replace(/^<!\[CDATA\[|\]\]>$/g, "");
    try {
      out.push(JSON.parse(raw) as Json);
    } catch {
      // Malformed JSON-LD is ignored, never "repaired" by guessing.
    }
  }
  return out;
}

function walk(v: Json, visit: (o: Obj) => void, depth = 0) {
  if (depth > 12 || v == null) return;
  if (Array.isArray(v)) {
    for (const x of v) walk(x, visit, depth + 1);
    return;
  }
  if (typeof v !== "object") return;
  visit(v);
  for (const [k, x] of Object.entries(v)) if (k !== "@context") walk(x, visit, depth + 1);
}

const str = (v: Json | undefined): string | null => (typeof v === "string" && v.trim() ? v.trim() : typeof v === "number" ? String(v) : null);
const num = (v: Json | undefined): number | null => {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && /^-?\d+(?:\.\d+)?$/.test(v.replace(/,/g, "").trim())) return Number(v.replace(/,/g, "").trim());
  return null;
};

function excerpt(o: Json): string {
  return JSON.stringify(o).slice(0, 400);
}

function addressFrom(v: Json | undefined): AddressValue | null {
  if (typeof v === "string") {
    const s = v.replace(/\s+/g, " ").trim();
    if (s.length < 10 || s.length > 600) return null;
    const pin = /\b(4\d{5})\b/.exec(s)?.[1] ?? null;
    return { address: s, postalCode: pin };
  }
  if (!isObj(v)) return null;
  if (!typesOf(v).includes("postaladdress") && !("streetAddress" in v)) return null;
  const parts = [str(v.streetAddress), str(v.addressLocality), str(v.addressRegion), str(v.postalCode)].filter((x): x is string => !!x);
  const uniq: string[] = [];
  for (const p of parts) if (!uniq.some((u) => u.toLowerCase().includes(p.toLowerCase()))) uniq.push(p);
  const address = uniq.join(", ").replace(/\s+/g, " ").trim();
  if (address.length < 10 || address.length > 600) return null;
  const pc = str(v.postalCode)?.replace(/\s/g, "") ?? null;
  return { address, postalCode: pc && /^\d{6}$/.test(pc) ? pc : null };
}

function geoFrom(v: Json | undefined): LocationValue | null {
  if (!isObj(v)) return null;
  const lat = num(v.latitude);
  const lng = num(v.longitude);
  if (lat == null || lng == null) return null;
  if (lat < MMR_BOUNDS.lat[0] || lat > MMR_BOUNDS.lat[1] || lng < MMR_BOUNDS.lng[0] || lng > MMR_BOUNDS.lng[1]) return null;
  return { lat: Math.round(lat * 1e6) / 1e6, lng: Math.round(lng * 1e6) / 1e6 };
}

function offersFrom(v: Json | undefined): { value: PriceValue; node: Obj } | null {
  const list = Array.isArray(v) ? v : v ? [v] : [];
  const prices: number[] = [];
  let node: Obj | null = null;
  for (const o of list) {
    if (!isObj(o)) continue;
    const cur = str(o.priceCurrency);
    if (cur && cur.toUpperCase() !== "INR") continue;
    for (const k of ["price", "lowPrice", "highPrice"] as const) {
      const n = num(o[k]);
      if (n != null && n >= PRICE_MIN_INR && n <= PRICE_MAX_INR) {
        prices.push(n);
        node ??= o;
      }
    }
    const spec = o.priceSpecification;
    if (isObj(spec)) {
      for (const k of ["price", "minPrice", "maxPrice"] as const) {
        const n = num(spec[k]);
        if (n != null && n >= PRICE_MIN_INR && n <= PRICE_MAX_INR) {
          prices.push(n);
          node ??= o;
        }
      }
    }
  }
  if (!prices.length || !node) return null;
  const min = Math.min(...prices);
  const max = Math.max(...prices);
  return { value: { priceMinInr: Math.round(min), priceMaxInr: max === min ? null : Math.round(max) }, node };
}

export function extractJsonLd(blocks: Json[]): { names: string[]; facts: ExtractedFact[]; text: string } {
  const names: string[] = [];
  const addressFacts: ExtractedFact[] = [];
  const locationFacts: ExtractedFact[] = [];
  const priceFacts: ExtractedFact[] = [];
  const projectNodeNames = new Set<string>();
  for (const b of blocks) {
    walk(b, (o) => {
      const types = typesOf(o);
      if (!types.some((t) => PROJECT_TYPES.has(t))) return;
      const name = str(o.name);
      if (name) {
        names.push(name);
        projectNodeNames.add(name.toLowerCase());
      }
      if (types.some((t) => ADDRESS_TYPES.has(t))) {
        const a = addressFrom(o.address);
        if (a) addressFacts.push({ kind: "address", value: a, evidence: excerpt(o.address!), via: "jsonld" });
        const g = geoFrom(o.geo);
        if (g) locationFacts.push({ kind: "location", value: g, evidence: excerpt(o.geo!), via: "jsonld" });
      }
      const off = offersFrom(o.offers);
      if (off) priceFacts.push({ kind: "price", value: off.value, evidence: excerpt(off.node), via: "jsonld" });
    });
  }
  // Several different named projects on one page (e.g. "other projects" lists): address/geo are ambiguous.
  const ambiguous = projectNodeNames.size > 1;
  const facts = [...(ambiguous ? [] : [...addressFacts, ...locationFacts]), ...(ambiguous ? [] : priceFacts)];
  return { names, facts: dedupeFacts(facts), text: JSON.stringify(blocks) };
}

/* ---------------------------------------------------------------------------------------------- */
/* Page                                                                                             */
/* ---------------------------------------------------------------------------------------------- */

function metaContent(html: string, prop: string): string | null {
  const re = new RegExp(`<meta\\b[^>]*(?:property|name)\\s*=\\s*["']${prop}["'][^>]*>`, "i");
  const tag = re.exec(html)?.[0];
  if (!tag) return null;
  const c = /content\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag);
  const v = c ? decodeEntities(c[1] ?? c[2] ?? "").trim() : "";
  return v || null;
}

/** First segment of a title: "Oberoi Esquire | 3 BHK in Goregaon" → "Oberoi Esquire". */
export function titleHead(s: string): string {
  return s.split(/\s+[|–—:-]\s+|\s*\|\s*/)[0].trim();
}

function dedupeFacts(facts: ExtractedFact[]): ExtractedFact[] {
  const seen = new Set<string>();
  return facts.filter((f) => {
    const k = `${f.kind}:${JSON.stringify(f.value)}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

export function extractPage(html: string, url: string): PageExtract {
  const blocks = parseJsonLdBlocks(html);
  const ld = extractJsonLd(blocks);
  const text = htmlToText(html);

  const names: string[] = [...ld.names];
  const og = metaContent(html, "og:title");
  if (og) names.push(titleHead(og));
  const h1 = /<h1\b[^>]*>([\s\S]*?)<\/h1\s*>/i.exec(html)?.[1];
  if (h1) names.push(stripTags(h1));
  const title = /<title\b[^>]*>([\s\S]*?)<\/title\s*>/i.exec(html)?.[1];
  if (title) names.push(titleHead(stripTags(title)));

  const reraIds = [...new Set([...findReraIds(text), ...findReraIds(ld.text)])];
  const reraEvidence: Record<string, string> = {};
  const upper = text.toUpperCase();
  const ldUpper = ld.text.toUpperCase();
  for (const id of reraIds) {
    const i = upper.indexOf(id);
    if (i >= 0) reraEvidence[id] = snippet(text, i - 60, i + id.length + 20);
    else {
      const j = ldUpper.indexOf(id);
      reraEvidence[id] = ld.text.slice(Math.max(0, j - 80), j + id.length + 20);
    }
  }

  const facts: ExtractedFact[] = [...ld.facts];
  const configs = findConfigurations(text);
  const usedPriceSpans: [number, number][] = [];
  for (const c of configs) {
    facts.push({ kind: "configuration", value: c.value, evidence: c.evidence, via: "text" });
    usedPriceSpans.push(...c.priceSpans);
  }
  for (const p of findPrices(text)) {
    if (usedPriceSpans.some(([s, e]) => p.index < e && p.index + p.length > s)) continue;
    facts.push({ kind: "price", value: { priceMinInr: p.min, priceMaxInr: p.max }, evidence: snippet(text, p.index - 60, p.index + p.length + 20), via: "text" });
  }
  return {
    url,
    reraIds,
    reraEvidence,
    names: [...new Set(names.map((n) => n.replace(/\s+/g, " ").trim()).filter((n) => n.length >= 2 && n.length <= 200))],
    facts: dedupeFacts(facts),
  };
}
