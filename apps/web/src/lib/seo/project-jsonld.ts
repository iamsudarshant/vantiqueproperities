/**
 * Project-page SEO helpers (contract C8): JSON-LD, a public FAQ and the page metadata, built from PUBLIC facts only.
 *
 * The caller (projects/[slug]/page.tsx) builds `PublicProjectFacts` from fields a public visitor may see. Location
 * detail (geo, street, postcode) is passed separately in `opts` and is emitted ONLY for staff (`team`) or when the
 * resolved public-access policy marks the location public (`locationPublic`). Nothing here reads the database.
 */
import type { Metadata } from "next";
import { STATUS_LABEL, TYPE_LABEL } from "@/lib/filters";
import { formatMonthYear } from "@/lib/format";

export type PublicProjectFacts = {
  slug: string;
  name: string;
  reraIds: string[];
  status: string | null;
  projectType: string | null;
  developer: string | null;
  taluka: string | null;
  district: string | null;
  originalCompletion: string | null;
  currentCompletion: string | null;
  registrationDate: string | null;
  updatedAt: string | null;
  /** Optional: area slugs so breadcrumbs can link to /areas/... (same trail as the visible Breadcrumbs). */
  districtSlug?: string | null;
  talukaSlug?: string | null;
  /** Optional: a public image (absolute or site-relative) for og:image / twitter:image. */
  image?: string | null;
};

export type ProjectJsonLdOpts = {
  team: boolean;
  geo?: { lat: number; lng: number } | null;
  street?: string | null;
  postalCode?: string | null;
  /** The public-access policy marks the location public (F11). Staff always get it. */
  locationPublic?: boolean;
  /** Site origin for absolute URLs; defaults to NEXT_PUBLIC_SITE_URL. */
  site?: string;
};

const DEFAULT_IMAGE = "/brand/vantique-logo-full.png";
const SITE_NAME = "Vantique Properties";

export function siteOrigin(site?: string): string {
  return (site ?? process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000").replace(/\/+$/, "");
}

function abs(site: string, path: string): string {
  return /^https?:\/\//i.test(path) ? path : `${site}${path.startsWith("/") ? "" : "/"}${path}`;
}

/** "2026-01-02 03:04:05" / "2026-01-02" / Date-ish string -> ISO 8601, or undefined when unparseable. */
function isoDate(v: string | null | undefined, dateOnly = false): string | undefined {
  if (!v) return undefined;
  const s = v.trim();
  const m = /^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2}(?::\d{2})?))?/.exec(s);
  if (!m) return undefined;
  if (dateOnly || !m[2]) return m[1];
  return `${m[1]}T${m[2].length === 5 ? `${m[2]}:00` : m[2]}Z`;
}

function whereText(f: PublicProjectFacts): string {
  return [f.taluka, f.district].filter(Boolean).join(", ");
}

function statusText(s: string | null): string | null {
  if (!s) return null;
  return STATUS_LABEL[s] ?? null;
}

function typeText(t: string | null): string | null {
  if (!t) return null;
  return TYPE_LABEL[t] ?? null;
}

export function projectPath(f: Pick<PublicProjectFacts, "slug">): string {
  return `/projects/${f.slug}`;
}

/** Breadcrumb trail identical to the visible one: Explore > district > taluka > project. */
export function projectCrumbs(f: PublicProjectFacts): { label: string; href?: string }[] {
  return [
    { label: "Explore", href: "/" },
    ...(f.district && f.districtSlug ? [{ label: f.district, href: `/areas/${f.districtSlug}` }] : []),
    ...(f.taluka && f.districtSlug && f.talukaSlug ? [{ label: f.taluka, href: `/areas/${f.districtSlug}/${f.talukaSlug}` }] : []),
    { label: f.name },
  ];
}

/**
 * Answer-ready Q&A from public fields only (AEO/VSO). Each answer is a short, self-contained sentence so it reads
 * well aloud and as a featured snippet. Questions without data are omitted, never invented.
 */
export function publicFaq(f: PublicProjectFacts): { q: string; a: string }[] {
  const out: { q: string; a: string }[] = [];
  const name = f.name;
  const ids = f.reraIds.filter(Boolean);
  if (ids.length) {
    out.push({
      q: `What is the MahaRERA registration number of ${name}?`,
      a: ids.length === 1
        ? `${name} is registered with MahaRERA under registration number ${ids[0]}.`
        : `${name} is registered with MahaRERA under ${ids.length} registration numbers: ${ids.join(", ")}.`,
    });
  }
  const where = whereText(f);
  if (where) {
    const place = f.taluka && f.district ? `${f.taluka}, in ${f.district} district` : where;
    out.push({ q: `Where is ${name} located?`, a: `${name} is located in ${place}, Maharashtra.` });
  }
  if (f.developer) {
    out.push({ q: `Who is the developer of ${name}?`, a: `${name} is developed by ${f.developer}, as listed in its MahaRERA registration.` });
  }
  const type = typeText(f.projectType);
  if (type) {
    out.push({ q: `What type of project is ${name}?`, a: `${name} is registered with MahaRERA as a ${type.toLowerCase()} project.` });
  }
  const status = statusText(f.status);
  if (status) {
    out.push({ q: `What is the current status of ${name}?`, a: `The MahaRERA status of ${name} is ${status}.` });
  }
  const current = f.currentCompletion ? formatMonthYear(f.currentCompletion) : "Unavailable";
  if (current !== "Unavailable") {
    const original = f.originalCompletion ? formatMonthYear(f.originalCompletion) : "Unavailable";
    const changed = original !== "Unavailable" && original !== current;
    out.push({
      q: `When is ${name} expected to be completed?`,
      a: changed
        ? `The proposed completion date of ${name} on MahaRERA is ${current}. The original proposed date was ${original}.`
        : `The proposed completion date of ${name} on MahaRERA is ${current}.`,
    });
  }
  const reg = f.registrationDate ? formatMonthYear(f.registrationDate) : "Unavailable";
  if (reg !== "Unavailable") {
    out.push({ q: `When was ${name} registered with MahaRERA?`, a: `${name} was registered with MahaRERA in ${reg}.` });
  }
  return out;
}

/** Residence + BreadcrumbList + FAQPage + WebPage. geo/street/postcode only when `team` or `locationPublic`. */
export function projectJsonLd(f: PublicProjectFacts, opts: ProjectJsonLdOpts): object[] {
  const site = siteOrigin(opts.site);
  const url = abs(site, projectPath(f));
  const withLocation = opts.team || opts.locationPublic === true;
  const residenceId = `${url}#residence`;
  const crumbsId = `${url}#breadcrumbs`;
  const faqId = `${url}#faq`;

  const address: Record<string, unknown> = { "@type": "PostalAddress", addressRegion: "Maharashtra", addressCountry: "IN" };
  if (f.taluka ?? f.district) address.addressLocality = f.taluka ?? f.district;
  if (f.district && f.taluka) address.addressSubregion = f.district;
  if (withLocation && opts.street) address.streetAddress = opts.street;
  if (withLocation && opts.postalCode) address.postalCode = opts.postalCode;

  const residence: Record<string, unknown> = {
    "@context": "https://schema.org",
    "@type": "Residence",
    "@id": residenceId,
    name: f.name,
    url,
    address,
  };
  const ids = f.reraIds.filter(Boolean);
  if (ids.length) residence.identifier = ids.map((id) => ({ "@type": "PropertyValue", propertyID: "MahaRERA", value: id }));
  if (withLocation && opts.geo && Number.isFinite(opts.geo.lat) && Number.isFinite(opts.geo.lng)) {
    residence.geo = { "@type": "GeoCoordinates", latitude: opts.geo.lat, longitude: opts.geo.lng };
  }

  const crumbs = projectCrumbs(f);
  const breadcrumb = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    "@id": crumbsId,
    itemListElement: crumbs.map((c, i) => ({
      "@type": "ListItem",
      position: i + 1,
      name: c.label,
      item: abs(site, c.href ?? projectPath(f)),
    })),
  };

  const faq = publicFaq(f);
  const out: object[] = [residence, breadcrumb];
  if (faq.length) {
    out.push({
      "@context": "https://schema.org",
      "@type": "FAQPage",
      "@id": faqId,
      mainEntity: faq.map((x) => ({ "@type": "Question", name: x.q, acceptedAnswer: { "@type": "Answer", text: x.a } })),
    });
  }

  const webPage: Record<string, unknown> = {
    "@context": "https://schema.org",
    "@type": "WebPage",
    "@id": url,
    url,
    name: projectTitle(f),
    description: projectDescription(f),
    inLanguage: "en-IN",
    isPartOf: { "@type": "WebSite", "@id": `${site}/#website`, name: SITE_NAME, url: `${site}/` },
    about: { "@id": residenceId },
    breadcrumb: { "@id": crumbsId },
    speakable: { "@type": "SpeakableSpecification", cssSelector: ["h1", "[data-public-faq] h3", "[data-public-faq] p"] },
  };
  const modified = isoDate(f.updatedAt);
  if (modified) webPage.dateModified = modified;
  if (f.image) webPage.primaryImageOfPage = { "@type": "ImageObject", url: abs(site, f.image) };
  out.push(webPage);
  return out;
}

export function projectTitle(f: PublicProjectFacts): string {
  const where = whereText(f);
  return `${f.name}${where ? ` · ${where}` : ""}`;
}

export function projectDescription(f: PublicProjectFacts): string {
  const where = whereText(f);
  const status = statusText(f.status) ?? f.status;
  const completion = formatMonthYear(f.currentCompletion);
  const parts = [
    `${f.name}${f.developer ? ` by ${f.developer}` : ""}${where ? ` in ${where}` : ""}.`,
    f.reraIds.length ? `MahaRERA ${f.reraIds.join(", ")}.` : "",
    status ? `Status: ${status}; completion ${completion}.` : `Completion ${completion}.`,
    "Sources and verification dates shown.",
  ];
  return parts.filter(Boolean).join(" ").slice(0, 300);
}

/** generateMetadata content for /projects/[slug]: title, description, canonical, Open Graph and Twitter card. */
export function projectMetadata(f: PublicProjectFacts, site: string): Metadata {
  const origin = siteOrigin(site);
  const path = projectPath(f);
  const title = projectTitle(f);
  const description = projectDescription(f);
  const image = abs(origin, f.image || DEFAULT_IMAGE);
  const imageEntry = f.image ? { url: image, alt: f.name } : { url: image, width: 3000, height: 1163, alt: SITE_NAME };
  return {
    title,
    description,
    alternates: { canonical: path },
    openGraph: {
      title: f.name,
      description,
      type: "website",
      url: abs(origin, path),
      siteName: SITE_NAME,
      locale: "en_IN",
      images: [imageEntry],
    },
    twitter: { card: "summary_large_image", title: f.name, description, images: [image] },
  };
}
