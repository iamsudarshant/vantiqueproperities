/**
 * Page extractors for the two portals whose robots.txt AND terms permit automated collection (audit 2026-11-17):
 * Housiey (housiey.com/projects/…) and Mumbai Property Exchange (mumbaipropertyexchange.com/project/…).
 *
 * Facts only: price range, configurations with carpet areas, possession, RERA number(s), and the names used for
 * matching. Marketing text, reviews and images are never read. Each fact keeps a short excerpt as admin-only evidence.
 * Pure functions (no network, no DB) so they are unit-tested on inline fixtures.
 */
import { decodeEntities, findReraIds, parseJsonLdBlocks } from "../enrich/extract";
import { mergeConfigs, parseAreaSqft, parseConfigLabel, parseDay, parsePossession, parsePriceInr, type ConfigFact } from "./parse";

export type AutomatedSource = "housiey" | "mpe";

export type MarketExtract = {
  source: AutomatedSource;
  url: string;
  name: string | null;
  developer: string | null;
  locality: string | null;
  pincode: string | null;
  reraIds: string[];
  priceMin: number | null;
  priceMax: number | null;
  priceOnRequest: boolean;
  priceBasis: "all_inclusive" | "base" | "unknown";
  /** Date the page says the price applies to ("as on 13 Nov 2026"), else null. */
  priceAsOf: string | null;
  carpetMinSqft: number | null;
  carpetMaxSqft: number | null;
  /** "YYYY-MM" or "ready". */
  possession: string | null;
  configs: ConfigFact[];
  method: "html_jsonld" | "html_text";
  evidence: string[];
  /** MPE only: location, address and the project's own media (owner permission 2026-12-17). */
  extra?: ListingExtra;
};

export type ListingExtra = {
  lat: number | null;
  lng: number | null;
  streetAddress: string | null;
  units: number | null;
  amenities: string[];
  /** Project photos (main first). */
  images: string[];
  floorPlans: string[];
  /** Self-hosted video files (mp4/webm). */
  videos: string[];
  /** YouTube video ids. */
  youtube: string[];
  /** PDF documents (brochures, price sheets). */
  documents: string[];
};

type Json = string | number | boolean | null | Json[] | { [k: string]: Json };
type Obj = { [k: string]: Json };

const isObj = (v: Json | undefined): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: Json | undefined): string | null => (typeof v === "string" && v.trim() ? decodeEntities(v.trim()) : typeof v === "number" ? String(v) : null);
const num = (v: Json | undefined): number | null => {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && /^\d+(?:\.\d+)?$/.test(v.replace(/,/g, "").trim())) return Number(v.replace(/,/g, "").trim());
  return null;
};
const typeOf = (o: Obj) => {
  const t = o["@type"];
  return (Array.isArray(t) ? t : [t]).filter((x): x is string => typeof x === "string").map((x) => x.toLowerCase());
};
const arr = (v: Json | undefined): Json[] => (Array.isArray(v) ? v : v == null ? [] : [v]);
const clip = (s: string, n = 200) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** All JSON-LD objects (top level and @graph members). */
function ldObjects(html: string): Obj[] {
  const out: Obj[] = [];
  for (const b of parseJsonLdBlocks(html) as Json[]) {
    for (const x of arr(b)) {
      if (!isObj(x)) continue;
      out.push(x);
      for (const g of arr(x["@graph"])) if (isObj(g)) out.push(g);
    }
  }
  return out;
}

function props(o: Obj): Map<string, string> {
  const m = new Map<string, string>();
  for (const p of arr(o.additionalProperty)) {
    if (!isObj(p)) continue;
    const k = str(p.name);
    const v = str(p.value);
    if (k && v) m.set(k.toLowerCase(), v);
  }
  return m;
}

function floorSize(v: Json | undefined): { min: number | null; max: number | null } {
  if (!isObj(v)) return { min: null, max: null };
  const unit = (str(v.unitCode) ?? str(v.unitText) ?? "FTK").toUpperCase();
  const k = unit === "MTK" || /SQ\s*M|M2|M²/.test(unit) ? 10.7639 : unit === "FTK" || /FT/.test(unit) ? 1 : NaN;
  if (!Number.isFinite(k)) return { min: null, max: null };
  const conv = (x: number | null) => (x == null ? null : Math.round(x * k));
  const value = conv(num(v.value));
  const min = conv(num(v.minValue)) ?? value;
  const max = conv(num(v.maxValue));
  const ok = (x: number | null) => x != null && x >= 100 && x <= 20_000;
  return { min: ok(min) ? min : null, max: ok(max) && max !== min ? max : null };
}

function offerRange(v: Json | undefined): { min: number | null; max: number | null } {
  for (const o of arr(v)) {
    if (!isObj(o)) continue;
    const cur = (str(o.priceCurrency) ?? "INR").toUpperCase();
    if (cur !== "INR") continue;
    const lo = num(o.lowPrice) ?? num(o.price);
    const hi = num(o.highPrice);
    const ok = (x: number | null) => x != null && x >= 500_000 && x <= 5_000_000_000;
    if (ok(lo)) return { min: Math.round(lo!), max: ok(hi) && hi! > lo! ? Math.round(hi!) : null };
  }
  return { min: null, max: null };
}

function rangeOf(configs: ConfigFact[], pick: (c: ConfigFact) => (number | null)[]): [number | null, number | null] {
  const v = configs.flatMap(pick).filter((x): x is number => x != null);
  if (!v.length) return [null, null];
  const mn = Math.min(...v);
  const mx = Math.max(...v);
  return [mn, mx === mn ? null : mx];
}

/* ------------------------------------------------------------------------------------------------ */
/* Housiey                                                                                           */
/* ------------------------------------------------------------------------------------------------ */

/** housiey.com/projects/<slug> (robots.txt disallows /project/ and /proj/, which are never requested). */
export function isHousieyProjectUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return /(^|\.)housiey\.com$/i.test(u.hostname) && /^\/projects\/[a-z0-9-]+\/?$/i.test(u.pathname);
  } catch {
    return false;
  }
}

/**
 * Housiey project page: JSON-LD RealEstateListing (name, address, floorSize, AggregateOffer, additionalProperty
 * "RERA Number" / "RERA Possession" / "Target Possession", brand) + FAQPage answers for per-BHK carpet areas and
 * all-inclusive prices. Returns null when the page has no RealEstateListing (not a project page).
 */
export function extractHousiey(html: string, url: string): MarketExtract | null {
  const objs = ldObjects(html);
  const listing = objs.find((o) => typeOf(o).includes("realestatelisting"));
  if (!listing) return null;
  const evidence: string[] = [];
  const p = props(listing);
  const name = str(listing.name);
  const addr = isObj(listing.address) ? listing.address : null;
  const reraIds = findReraIds([...p.entries()].filter(([k]) => k.includes("rera")).map(([, v]) => v).join(" "));
  if (reraIds.length) evidence.push(`RERA Number: ${reraIds.join(", ")}`);
  const offer = offerRange(listing.offers);
  if (offer.min != null) evidence.push(`offers: lowPrice ${offer.min}${offer.max ? `, highPrice ${offer.max}` : ""} INR`);
  const area = floorSize(listing.floorSize);
  const possRaw = p.get("rera possession") ?? p.get("target possession") ?? null;
  if (possRaw) evidence.push(`${p.has("rera possession") ? "RERA Possession" : "Target Possession"}: ${possRaw}`);
  const brand = isObj(listing.brand) ? str(listing.brand.name) : null;

  // FAQ answers: "What is the carpet area of a 2BHK in X?" / "What is the all-inclusive price of a 2BHK in X?"
  const faq = objs.find((o) => typeOf(o).includes("faqpage"));
  const rows: ConfigFact[] = [];
  let allInclusive = false;
  for (const q of arr(faq?.mainEntity)) {
    if (!isObj(q)) continue;
    const question = str(q.name) ?? "";
    const answer = isObj(q.acceptedAnswer) ? str(q.acceptedAnswer.text) ?? "" : "";
    const carpetQ = /carpet area of an? (.+?) in /i.exec(question);
    const priceQ = /(all-inclusive )?price of an? (.+?) in /i.exec(question);
    if (carpetQ) {
      const cfg = parseConfigLabel(carpetQ[1]);
      if (!cfg) continue;
      for (const part of answer.split("•").slice(1)) {
        const a = parseAreaSqft(part);
        if (a) rows.push({ ...cfg, carpetMinSqft: a.minSqft, carpetMaxSqft: a.maxSqft, priceMin: null, priceMax: null });
      }
      evidence.push(clip(`${question.trim()} ${answer.replace(/\s+/g, " ").trim()}`));
    } else if (priceQ) {
      const cfg = parseConfigLabel(priceQ[2]);
      if (!cfg) continue;
      if (priceQ[1] || /all-inclusive/i.test(answer)) allInclusive = true;
      for (const part of answer.split("•").slice(1)) {
        const a = parseAreaSqft(part);
        const priceText = part.split(/–|—| - /).slice(1).join(" ") || part;
        const pr = parsePriceInr(priceText);
        if (pr?.kind === "value") rows.push({ ...cfg, carpetMinSqft: a?.minSqft ?? null, carpetMaxSqft: a?.maxSqft ?? null, priceMin: pr.min, priceMax: pr.max });
      }
      evidence.push(clip(`${question.trim()} ${answer.replace(/\s+/g, " ").trim()}`));
    }
  }
  // Configurations listed without FAQ details ("numberOfRooms": "2BHK,1BHK") still count as offered.
  for (const r of (str(listing.numberOfRooms) ?? "").split(",")) {
    const cfg = parseConfigLabel(r);
    if (cfg && !rows.some((x) => x.label === cfg.label)) rows.push({ ...cfg, carpetMinSqft: null, carpetMaxSqft: null, priceMin: null, priceMax: null });
  }
  const configs = mergeConfigs(rows);
  const [cMin, cMax] = area.min != null ? [area.min, area.max] : rangeOf(configs, (c) => [c.carpetMinSqft, c.carpetMaxSqft]);
  const [pMin, pMax] = offer.min != null ? [offer.min, offer.max] : rangeOf(configs, (c) => [c.priceMin, c.priceMax]);
  return {
    source: "housiey", url, name: name ? name.replace(new RegExp(`\\s+${escapeRe(str(addr?.addressLocality) ?? "\u0000")}$`, "i"), "").trim() : null,
    developer: brand, locality: str(addr?.addressLocality), pincode: str(addr?.postalCode),
    reraIds, priceMin: pMin, priceMax: pMax, priceOnRequest: false, priceBasis: pMin != null && allInclusive ? "all_inclusive" : "unknown", priceAsOf: null,
    carpetMinSqft: cMin, carpetMaxSqft: cMax, possession: parsePossession(possRaw), configs, method: "html_jsonld", evidence,
  };
}

/* ------------------------------------------------------------------------------------------------ */
/* Mumbai Property Exchange                                                                          */
/* ------------------------------------------------------------------------------------------------ */

/** mumbaipropertyexchange.com/project/<slug>/<id> */
export function isMpeProjectUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return /(^|\.)mumbaipropertyexchange\.com$/i.test(u.hostname) && /^\/project\/[a-z0-9-]+\/\d+\/?$/i.test(u.pathname);
  } catch {
    return false;
  }
}

/**
 * MPE project page: JSON-LD ApartmentComplex — additionalProperty "MahaRERA" / "Possession" / "Lifecycle",
 * accommodationFloorPlan (per-BHK carpet ranges), description ("… priced ₹2.48 Cr as on 13 Nov 2026 (indicative)").
 * Only the new-sale price stated for the project is taken; rents, resale asks and per-sq-ft rates are ignored.
 */
export function extractMpe(html: string, url: string): MarketExtract | null {
  const objs = ldObjects(html);
  const proj = objs.find((o) => typeOf(o).includes("apartmentcomplex") || typeOf(o).includes("residence"));
  if (!proj) return null;
  const evidence: string[] = [];
  const p = props(proj);
  const description = str(proj.description) ?? "";
  const reraIds = findReraIds(p.get("maharera") ?? p.get("rera") ?? description);
  if (reraIds.length) evidence.push(`MahaRERA: ${reraIds.join(", ")}`);
  const addr = isObj(proj.address) ? proj.address : null;
  const developer = /\bproject by (.+?) (?:in|on|at|near) /i.exec(description)?.[1]?.trim() ?? null;

  const rows: ConfigFact[] = [];
  for (const fp of arr(proj.accommodationFloorPlan)) {
    if (!isObj(fp)) continue;
    const cfg = parseConfigLabel(str(fp.name)) ?? (num(fp.numberOfBedrooms) ? parseConfigLabel(`${num(fp.numberOfBedrooms)} BHK`) : null);
    if (!cfg) continue;
    const a = floorSize(fp.floorSize);
    const pr = offerRange(fp.offers);
    rows.push({ ...cfg, carpetMinSqft: a.min, carpetMaxSqft: a.max, priceMin: pr.min, priceMax: pr.max });
    evidence.push(clip(`${str(fp.name) ?? cfg.label}: ${a.min ?? "?"}${a.max ? `–${a.max}` : ""} sq ft`));
  }
  const configs = mergeConfigs(rows);

  // Project price: structured offers if present, else the description's "priced ₹X[–₹Y] as on <date>".
  let { min: pMin, max: pMax } = offerRange(proj.offers);
  let asOf: string | null = null;
  const lifecycle = (p.get("lifecycle") ?? "").toLowerCase();
  const soldOut = /sold out/i.test(lifecycle) || /\bsold out by the developer\b/i.test(description);
  const priced = /\bpriced\s+(?:from\s+)?(₹[^()]*?)\s+as on\s+(\d{1,2}\s+[A-Za-z]{3,9}\s+20\d{2})/i.exec(description);
  if (pMin == null && priced && !soldOut) {
    const pr = parsePriceInr(priced[1]);
    if (pr?.kind === "value") {
      pMin = pr.min;
      pMax = pr.max;
      asOf = parseDay(priced[2]);
      evidence.push(clip(priced[0]));
    }
  }
  const onRequest = !soldOut && pMin == null && /\bprice on request\b/i.test(description);
  const [cMin, cMax] = rangeOf(configs, (c) => [c.carpetMinSqft, c.carpetMaxSqft]);
  const possRaw = p.get("possession") ?? /proposed possession:?\s*([A-Za-z]{3,9}\s+20\d{2})/i.exec(description)?.[1] ?? null;
  if (possRaw) evidence.push(`Possession: ${possRaw}`);
  const extra = mpeExtra(html, url, objs, proj);
  return {
    extra,
    source: "mpe", url, name: str(proj.name), developer, locality: str(addr?.addressLocality), pincode: str(addr?.postalCode),
    reraIds, priceMin: pMin, priceMax: pMax, priceOnRequest: onRequest, priceBasis: "unknown", priceAsOf: asOf,
    carpetMinSqft: cMin, carpetMaxSqft: cMax, possession: parsePossession(possRaw), configs, method: "html_jsonld", evidence,
  };
}

const MMR_BOX = { lat: [18.0, 20.5], lng: [72.0, 74.0] };

/** Absolute https URL on the MPE host, without fragment; null for anything else. */
function mpeUrl(raw: string, base: string): string | null {
  try {
    const u = new URL(decodeEntities(raw.trim()), base);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    if (!/(^|\.)mumbaipropertyexchange\.com$/i.test(u.hostname)) return null;
    u.hash = "";
    u.protocol = "https:";
    return u.toString();
  } catch {
    return null;
  }
}

/**
 * Coordinates, street address, unit count, amenities and the project's own media on an MPE page. Media is taken
 * only from the project's folders (/img/projects/<id>/, /photos/projects/<slug>…), never from related-project
 * cards, news images or the site chrome.
 */
export function mpeExtra(html: string, url: string, objs: Obj[], proj: Obj): ListingExtra {
  const id = /\/project\/([a-z0-9-]+)\/(\d+)/i.exec(url);
  const slug = id?.[1] ?? "-no-slug-";
  const pid = id?.[2] ?? "-no-id-";
  const projects = objs.filter((o) => typeOf(o).includes("apartmentcomplex") || typeOf(o).includes("residence"));
  const product = objs.find((o) => typeOf(o).includes("product"));

  let lat: number | null = null;
  let lng: number | null = null;
  for (const o of projects) {
    if (!isObj(o.geo)) continue;
    const a = num(o.geo.latitude);
    const b = num(o.geo.longitude);
    if (a != null && b != null && a >= MMR_BOX.lat[0] && a <= MMR_BOX.lat[1] && b >= MMR_BOX.lng[0] && b <= MMR_BOX.lng[1]) {
      lat = Math.round(a * 1e6) / 1e6;
      lng = Math.round(b * 1e6) / 1e6;
      break;
    }
  }
  const streetAddress = projects.map((o) => (isObj(o.address) ? str(o.address.streetAddress) : null)).find((x) => !!x) ?? null;
  const p = props(proj);
  const unitsObj = isObj(proj.numberOfAccommodationUnits) ? num(proj.numberOfAccommodationUnits.value) : null;
  const unitsRaw = unitsObj ?? num(p.get("total units"));
  const units = unitsRaw != null && unitsRaw > 0 && unitsRaw < 100_000 ? Math.round(unitsRaw) : null;
  const amenities = [...new Set(arr(proj.amenityFeature).flatMap((a) => (isObj(a) && a.value !== false && str(a.name) ? [str(a.name)!.slice(0, 120)] : [])))].slice(0, 60);

  const own = (u: string) => {
    const path = new URL(u).pathname.toLowerCase();
    return path.startsWith(`/img/projects/${pid}/`) || path.startsWith(`/photos/projects/${slug.toLowerCase()}`);
  };
  const images: string[] = [];
  const floorPlans: string[] = [];
  const videos: string[] = [];
  const documents: string[] = [];
  const push = (list: string[], u: string | null) => {
    if (u && own(u) && !list.includes(u)) list.push(u);
  };
  for (const o of [...projects, ...(product ? [product] : [])]) {
    for (const im of arr(o.image)) push(images, typeof im === "string" ? mpeUrl(im, url) : isObj(im) ? mpeUrl(str(im.url) ?? str(im.contentUrl) ?? "", url) : null);
    for (const fp of arr(o.accommodationFloorPlan)) if (isObj(fp) && str(fp.layoutImage)) push(floorPlans, mpeUrl(str(fp.layoutImage)!, url));
  }
  // Everything else under the project's own folders in the markup (gallery, videos, PDFs). Thumbnails are skipped.
  for (const m of html.matchAll(/(?:src|href|data-src|content)=["']([^"']+)["']/gi)) {
    const u = mpeUrl(m[1], url);
    if (!u || !own(u)) continue;
    const path = new URL(u).pathname.toLowerCase();
    if (/_thumb\.[a-z]+$/.test(path)) continue;
    if (/\.(mp4|webm|mov)$/.test(path)) push(videos, u);
    else if (/\.pdf$/.test(path)) push(documents, u);
    else if (/\.(jpe?g|png|webp)$/.test(path)) push(/(floor|plan|layout)/.test(path.split("/").pop() ?? "") ? floorPlans : images, u);
  }
  const fpSet = new Set(floorPlans);
  const youtube = [...new Set([...html.matchAll(/data-yt=["']([A-Za-z0-9_-]{11})["']/g)].map((m) => m[1]))].slice(0, 10);
  return {
    lat, lng, streetAddress, units, amenities, images: images.filter((u) => !fpSet.has(u)).slice(0, 20), floorPlans: floorPlans.slice(0, 20),
    videos: videos.slice(0, 10), youtube, documents: documents.slice(0, 10),
  };
}

function escapeRe(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function extractFor(source: AutomatedSource, html: string, url: string): MarketExtract | null {
  return source === "housiey" ? extractHousiey(html, url) : extractMpe(html, url);
}

/** Does the extract carry any market fact worth storing? */
export function hasMarketFacts(e: MarketExtract): boolean {
  return e.priceMin != null || e.priceOnRequest || e.carpetMinSqft != null || e.configs.length > 0 || e.possession != null;
}
