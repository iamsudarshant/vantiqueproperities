/**
 * Market-data sources and what each may be used for: the compliance audit of 2026-11-17 in code
 * (docs/MARKET_DATA.md has the robots.txt findings and the exact terms clauses).
 *
 *  - automated:  robots.txt AND the published terms permit automated collection → adapters may fetch facts.
 *  - manual:     a person may read the page and record facts with the URL (all except Square Yards, whose terms
 *                forbid even an "equivalent manual process").
 *  - publicDisplay: a manual entry citing this source may be shown on the public site (labelled with source + date).
 *                Portals whose terms forbid reproduction/redistribution are internal reference only.
 *
 * Automated portal reads are public only where automatedPublic is set (owner decisions: Housiey 2026-11-17, MPE 2026-12-17),
 * ranked below developer / MahaRERA data. Photos are taken only from MPE, under the owner's permission of 2026-12-17.
 */

export type MarketConfidence = "verified" | "developer_claim" | "manual_cited" | "portal_claim" | "licensed_feed";

export type MarketSource = {
  code: string;
  name: string;
  /** source_registry.code */
  registryCode: string | null;
  /** Hosts (without www.) that belong to this source; empty = any non-portal host. */
  hosts: string[];
  automated: boolean;
  /** Owner decisions (Housiey 2026-11-17, MPE 2026-12-17): automated reads may be the public price (lowest rank, "portal_listed"). */
  automatedPublic: boolean;
  manual: boolean;
  publicDisplay: boolean;
  /** Confidence given to a manual entry citing this source. */
  manualConfidence: MarketConfidence;
  termsUrl: string | null;
  /** Short verdict shown in the admin UI. */
  verdict: string;
};

export const MARKET_SOURCES: MarketSource[] = [
  {
    code: "developer_official", name: "Developer's official website", registryCode: "developer_site", hosts: [],
    automated: false, automatedPublic: false, manual: true, publicDisplay: true, manualConfidence: "developer_claim", termsUrl: null,
    verdict: "Preferred. Automated crawling only through Admin → Enrichment (approved sites, robots.txt honoured); manual entry allowed. Shown as \"Developer-published price\".",
  },
  {
    code: "developer_document", name: "Developer brochure / price sheet / ad (with URL)", registryCode: "developer_site", hosts: [],
    automated: false, automatedPublic: false, manual: true, publicDisplay: true, manualConfidence: "developer_claim", termsUrl: null,
    verdict: "Developer's own publication. Manual entry; shown as \"Developer-published price\".",
  },
  {
    code: "maharera", name: "MahaRERA project page / filing", registryCode: "maharera_portal",
    hosts: ["maharera.maharashtra.gov.in", "maharerait.maharashtra.gov.in", "maharera.mahaonline.gov.in"],
    automated: false, automatedPublic: false, manual: true, publicDisplay: true, manualConfidence: "verified", termsUrl: null,
    verdict: "Regulatory filing (carpet areas, possession). Manual only: portal is CAPTCHA/JS-gated and robots.txt answers 403.",
  },
  {
    code: "housiey", name: "Housiey", registryCode: "portal_housiey", hosts: ["housiey.com"],
    automated: true, automatedPublic: true, manual: true, publicDisplay: true, manualConfidence: "manual_cited", termsUrl: "https://housiey.com/disclaimer",
    verdict: "robots.txt allows /projects/; no terms of use published (disclaimer/privacy only). Facts collected automatically or cited manually; both may be shown publicly (owner decision 2026-11-17), automated reads ranked last.",
  },
  {
    code: "mpe", name: "Mumbai Property Exchange", registryCode: "portal_mpe", hosts: ["mumbaipropertyexchange.com"],
    automated: true, automatedPublic: true, manual: true, publicDisplay: true, manualConfidence: "manual_cited", termsUrl: "https://www.mumbaipropertyexchange.com/about/terms",
    verdict: "robots.txt allows /project/. Owner holds permission (2026-12-17) to use MPE prices, locations and photos: shown publicly as \"Mumbai Property Exchange, checked <date>\", ranked below developer and MahaRERA data. Prices are indicative. Collected slowly (≥10 s per page, stop on HTTP 429).",
  },
  {
    code: "magicbricks", name: "MagicBricks", registryCode: "portal_magicbricks", hosts: ["magicbricks.com"],
    automated: false, automatedPublic: false, manual: true, publicDisplay: false, manualConfidence: "manual_cited", termsUrl: "https://property.magicbricks.com/terms/terms.html",
    verdict: "Terms prohibit automated extraction and claim IP in listings. Manual internal reference only.",
  },
  {
    code: "nobroker", name: "NoBroker", registryCode: "portal_nobroker", hosts: ["nobroker.in", "nobroker.com"],
    automated: false, automatedPublic: false, manual: true, publicDisplay: false, manualConfidence: "manual_cited", termsUrl: "https://www.nobroker.in/terms-and-condition",
    verdict: "Terms forbid making content available to third parties / building a competing product. Manual internal reference only.",
  },
  {
    code: "proptiger", name: "PropTiger", registryCode: "portal_proptiger", hosts: ["proptiger.com"],
    automated: false, automatedPublic: false, manual: true, publicDisplay: false, manualConfidence: "manual_cited", termsUrl: "https://www.proptiger.com/user-agreement",
    verdict: "robots.txt disallows /project/*; terms forbid reproduction. Manual internal reference only.",
  },
  {
    code: "99acres", name: "99acres", registryCode: "portal_99acres", hosts: ["99acres.com"],
    automated: false, automatedPublic: false, manual: true, publicDisplay: false, manualConfidence: "manual_cited", termsUrl: null,
    verdict: "Blocks generic clients (403 on robots.txt and terms). Manual internal reference only.",
  },
  {
    code: "housing", name: "Housing.com", registryCode: "portal_housing", hosts: ["housing.com"],
    automated: false, automatedPublic: false, manual: true, publicDisplay: false, manualConfidence: "manual_cited", termsUrl: null,
    verdict: "Bot wall (406) on robots.txt and terms. Manual internal reference only.",
  },
  {
    code: "makaan", name: "Makaan", registryCode: "portal_makaan", hosts: ["makaan.com"],
    automated: false, automatedPublic: false, manual: true, publicDisplay: false, manualConfidence: "manual_cited", termsUrl: null,
    verdict: "Redirects to Housing.com (same bot wall). Manual internal reference only.",
  },
  {
    code: "squareyards", name: "Square Yards", registryCode: "portal_squareyards", hosts: ["squareyards.com"],
    automated: false, automatedPublic: false, manual: false, publicDisplay: false, manualConfidence: "manual_cited", termsUrl: "https://www.squareyards.com/terms",
    verdict: "Terms forbid robots AND \"any similar or equivalent manual process\" to acquire or copy content. Not used at all.",
  },
  {
    code: "other", name: "Other website (not a listing portal)", registryCode: null, hosts: [],
    automated: false, automatedPublic: false, manual: true, publicDisplay: false, manualConfidence: "manual_cited", termsUrl: null,
    verdict: "Recorded for internal reference. Not displayed publicly until its terms are reviewed.",
  },
];

/** Sources whose automated reads may be public (owner decision 2026-11-17). */
export const AUTOMATED_PUBLIC_CODES = () => MARKET_SOURCES.filter((s) => s.automatedPublic).map((s) => s.code);

const BY_CODE = new Map(MARKET_SOURCES.map((s) => [s.code, s]));
export const marketSource = (code: string): MarketSource | null => BY_CODE.get(code) ?? null;

/** Known portal / aggregator hosts (a developer-official or "other" entry may not point at one of these). */
const PORTAL_HOSTS = [
  ...MARKET_SOURCES.flatMap((s) => (s.code.startsWith("developer") || s.code === "maharera" || s.code === "other" ? [] : s.hosts)),
  "commonfloor.com", "propequity.in", "anarock.com", "quikr.com", "olx.in", "sulekha.com", "justdial.com", "realestateindia.com",
  "propertywala.com", "roofandfloor.com", "houssed.com", "nestaway.com", "google.com", "google.co.in", "facebook.com", "instagram.com",
];

export function hostOf(url: string): string | null {
  try {
    const u = new URL(url);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    return u.hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return null;
  }
}

const hostIn = (host: string, list: string[]) => list.some((h) => host === h || host.endsWith(`.${h}`));

/** Which listed source a URL belongs to (by host), if any. */
export function sourceForUrl(url: string): MarketSource | null {
  const h = hostOf(url);
  if (!h) return null;
  return MARKET_SOURCES.find((s) => s.hosts.length && hostIn(h, s.hosts)) ?? null;
}

/**
 * Validate a manual entry's source + URL against the policy. Returns the source or an error message.
 * The URL must belong to the chosen source (portal hosts), and developer / "other" entries may not cite a portal.
 */
export function checkManualSource(code: string, url: string): MarketSource | string {
  const s = marketSource(code);
  if (!s) return "Choose a source from the list.";
  const host = hostOf(url);
  if (!host) return "The source URL must be an http(s) link.";
  if (url.length > 1000) return "The source URL is longer than 1,000 characters.";
  const actual = sourceForUrl(url);
  if (actual && actual.code !== s.code) return `That URL is on ${actual.name}: choose "${actual.name}" as the source.`;
  if (!s.manual) return `${s.name}: its terms forbid copying its content, even by hand (${s.verdict})`;
  if (s.hosts.length && !hostIn(host, s.hosts)) return `The URL is not on ${s.name} (${s.hosts.join(", ")}).`;
  if (!s.hosts.length && hostIn(host, PORTAL_HOSTS)) return "That URL is on a listing portal or search/social site: choose the portal as the source, or cite the developer's own page.";
  return s;
}

/** Label shown with a public price. */
export function priceLabel(basis: "verified" | "developer_claim" | "staff_cited" | "manual_cited" | "portal_listed", sourceName: string, asOf: string | null): string {
  const d = asOf ? formatDay(asOf) : null;
  const when = d ? `, ${d}` : "";
  switch (basis) {
    case "verified":
      return `Verified price${when}`;
    case "developer_claim":
      return `Developer-published price${when}`;
    case "staff_cited":
      return `Price from cited source${when}`;
    case "manual_cited":
    case "portal_listed":
      return `${sourceName}${d ? `, checked ${d}` : ""}`;
  }
}

/** "2026-11-13" → "13 Nov 2026". */
export function formatDay(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!m) return iso;
  const mon = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][Number(m[2]) - 1];
  return mon ? `${Number(m[3])} ${mon} ${m[1]}` : iso;
}
