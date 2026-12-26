/**
 * Developer official websites as an independent coordinate source (pure helpers; the crawl is in
 * scripts/geoverify-sites.ts and uses the enrichment module's PoliteFetcher: robots.txt on every hop,
 * ≥ 5 s per host, Crawl-delay honoured, generic User-Agent, no cookies/forms/CAPTCHA).
 *
 * A page counts only when it shows MahaRERA ID(s) that all belong to ONE registry project (the enrichment
 * matching rule 1, docs/ENRICHMENT.md). A coordinate repeated on pages of different projects (a corporate-office
 * map in the footer) is site-wide and dropped.
 */
import { findReraIds, htmlToText } from "../enrich/extract";
import { isBlockedHost } from "../enrich/sites";
import { extractCoordinates, type ExtractedCoord } from "./coords";

/**
 * Seed list: the brands' own primary domains (the developer's homepage as printed in its MahaRERA filings /
 * annual reports). Curated by hand; each is still subject to robots.txt, and any domain on the portal blocklist is
 * refused. Owners can extend it with --site=<url>.
 */
export const SEED_SITES: Array<{ url: string; label: string }> = [
  { url: "https://www.lodhagroup.com/", label: "Lodha (Macrotech Developers)" },
  { url: "https://www.godrejproperties.com/", label: "Godrej Properties" },
  { url: "https://www.rahejauniversal.com/", label: "Raheja Universal" },
  { url: "https://www.lntrealty.com/", label: "L&T Realty" },
  { url: "https://www.raymondrealty.in/", label: "Raymond Realty" },
  { url: "https://www.sunteckindia.com/", label: "Sunteck Realty" },
  { url: "https://www.runwal.com/", label: "Runwal" },
  { url: "https://www.puranikbuilders.com/", label: "Puranik Builders" },
  { url: "https://www.jpinfra.com/", label: "JP Infra" },
  { url: "https://www.mahindralifespaces.com/", label: "Mahindra Lifespaces" },
  { url: "https://www.providenthousing.com/", label: "Provident Housing" },
  { url: "https://www.krahejacorp.com/", label: "K Raheja Corp" },
  { url: "https://www.hiranandani.com/", label: "Hiranandani" },
  { url: "https://www.kalpataru.com/", label: "Kalpataru" },
  { url: "https://www.rustomjee.com/", label: "Rustomjee" },
  { url: "https://www.oberoirealty.com/", label: "Oberoi Realty" },
  { url: "https://www.piramalrealty.com/", label: "Piramal Realty" },
  { url: "https://www.birlaestates.com/", label: "Birla Estates" },
  { url: "https://www.adanirealty.com/", label: "Adani Realty" },
  { url: "https://www.kanakia.com/", label: "Kanakia" },
  { url: "https://www.hubtown.co.in/", label: "Hubtown" },
  { url: "https://www.marathon.in/", label: "Marathon" },
  { url: "https://www.dostirealty.com/", label: "Dosti Realty" },
  { url: "https://www.thewadhwagroup.com/", label: "The Wadhwa Group" },
  { url: "https://www.arihantsuperstructures.com/", label: "Arihant Superstructures" },
  { url: "https://www.shapoorjirealty.com/", label: "Shapoorji Pallonji Real Estate" },
  { url: "https://www.tatarealty.in/", label: "Tata Realty / Tata Housing" },
  { url: "https://www.ajmera.com/", label: "Ajmera" },
  { url: "https://www.koltepatil.com/", label: "Kolte Patil" },
  { url: "https://www.prestigeconstructions.com/", label: "Prestige" },
  { url: "https://www.shethcreators.com/", label: "Sheth Creators" },
  { url: "https://www.paradisegroup.co.in/", label: "Paradise Group" },
];

export function isAllowedSeed(url: string): boolean {
  try {
    return !isBlockedHost(new URL(url).hostname);
  } catch {
    return false;
  }
}

/** MMR place words in a URL path: those pages are crawled first. */
const MMR_URL = /mumbai|thane|navi|panvel|kalyan|dombivli|borivali|andheri|worli|powai|goregaon|malad|kandivali|mulund|bhiwandi|vasai|virar|palghar|kharghar|ulwe|taloja|chembur|wadala|byculla|bandra|vikhroli|ghatkopar|bhandup|dahisar|mira|bhayandar|ambernath|badlapur|karjat|khopoli|alibag|kanjur|sion|parel|dadar|juhu|kurla|airoli|vashi|nerul|belapur|seawoods|majiwada|ghodbunder|kolshet|balkum|kasarvadavali|upavan|palava|lower-parel|mahalaxmi|tardeo|khar|santacruz|vile-parle|jogeshwari|oshiwara|versova|matunga|kalwa|mumbra|shil|titwala|neral|pen|uran|dronagiri|kamothe|kalamboli|ghansoli|rabale|sanpada|kopar|vikroli/i;

export function urlPriority(url: string): number {
  try {
    const p = new URL(url).pathname.toLowerCase();
    if (/pune|bangalore|bengaluru|hyderabad|chennai|gurgaon|gurugram|noida|delhi|kolkata|ahmedabad|nagpur|nashik|goa|indore|kochi|mysuru|mysore|chandigarh/.test(p)) return 3;
    if (MMR_URL.test(p)) return 0;
    if (/project|residential|propert/.test(p)) return 1;
    return 2;
  } catch {
    return 9;
  }
}

export type PageAnalysis = { reraIds: string[]; coords: ExtractedCoord[] };

export function analyzePage(html: string): PageAnalysis {
  return { reraIds: findReraIds(htmlToText(html) + " " + html), coords: extractCoordinates(html) };
}

export type SitePage = { url: string; projectIds: number[]; coords: ExtractedCoord[]; retrievedAt: string };

export type SiteObservationOut = {
  projectId: number;
  lat: number;
  lng: number;
  url: string;
  kind: ExtractedCoord["kind"];
  score: number;
  excerpt: string;
  retrievedAt: string;
  reraIds: string[];
};

/**
 * Turn the analysed pages of ONE site into observations:
 *  - pages must map to exactly one project (all their RERA IDs belong to it);
 *  - coordinates seen on pages of ≥ 2 different projects, or on ≥ 3 pages of the site, are site-wide → dropped;
 *  - coarse coordinates (< 4 decimals) are dropped (locality level, never a pin);
 *  - a page with several remaining distinct points (> 250 m apart) is ambiguous → dropped.
 * Base score 0.60; the run script raises it to 0.70 only when the point is inside the registered taluka.
 */
export function siteObservations(pages: SitePage[], reraByProject: Map<number, string[]>, agreeM = 250): SiteObservationOut[] {
  const key = (c: { lat: number; lng: number }) => `${c.lat.toFixed(4)},${c.lng.toFixed(4)}`;
  const pagesPer = new Map<string, number>();
  const projectsPer = new Map<string, Set<number>>();
  for (const p of pages) {
    for (const k of new Set(p.coords.map(key))) {
      pagesPer.set(k, (pagesPer.get(k) ?? 0) + 1);
      const s = projectsPer.get(k) ?? new Set<number>();
      for (const id of p.projectIds) s.add(id);
      projectsPer.set(k, s);
    }
  }
  const out: SiteObservationOut[] = [];
  for (const p of pages) {
    if (p.projectIds.length !== 1) continue;
    const pid = p.projectIds[0];
    const usable = p.coords.filter((c) => !c.coarse && (pagesPer.get(key(c)) ?? 0) < 3 && (projectsPer.get(key(c))?.size ?? 0) <= 1);
    if (!usable.length) continue;
    const far = usable.some((a) => usable.some((b) => Math.hypot((a.lat - b.lat) * 111_000, (a.lng - b.lng) * 105_000) > agreeM));
    if (far) continue;
    const c = usable.find((x) => x.kind === "schema_geo") ?? usable.find((x) => x.kind === "map_embed") ?? usable[0];
    out.push({
      projectId: pid, lat: c.lat, lng: c.lng, url: p.url, kind: c.kind, score: 0.6, excerpt: c.excerpt,
      retrievedAt: p.retrievedAt, reraIds: reraByProject.get(pid) ?? [],
    });
  }
  return out;
}
