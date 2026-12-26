/**
 * Builder logo discovery from an official website's home page (pure; no I/O).
 *
 * Candidates, in order of how likely they are to be the brand logo:
 *   header <img> whose alt / class / id / src mentions "logo"  ·  JSON-LD Organization.logo  ·  any other "logo" <img>
 *   <link rel="apple-touch-icon">  ·  <link rel="icon"> (favicon)  ·  og:image (often a banner photo: lowest)
 * Partner / award / bank / social-network / RERA logos are excluded.
 *
 * After download the ranking is: SVG  >  PNG at least 200 px  >  everything else (spec: prefer SVG or a
 * transparent PNG ≥ 200 px); ties are broken by the source hint score, then by size.
 */
import { bestFromSrcset, fileName, findTags, headerRanges, inRanges, parseJsonLdBlocks, resolveUrl, words } from "./html";

export type LogoSource = "header_img" | "jsonld" | "img" | "apple_touch_icon" | "icon" | "og_image";

export type LogoCandidate = {
  url: string;
  source: LogoSource;
  /** Pre-download likelihood (higher is better). */
  hint: number;
  /** Declared size from `sizes="180x180"` or width/height attributes, when present. */
  declaredSize: number | null;
  note: string;
};

const SOURCE_HINT: Record<LogoSource, number> = {
  header_img: 60,
  jsonld: 50,
  img: 35,
  apple_touch_icon: 30,
  icon: 15,
  og_image: 5,
};

/** Logos that are NOT the developer's own brand. */
const NOT_OWN_LOGO =
  / (?:partner|partners|award|awards|bank|banks|lender|client|clients|certif\w*|iso|rera|maharera|igbc|leed|griha|crisil|icra|newspaper|press|media|featured|facebook|fb|instagram|insta|twitter|x logo|linkedin|youtube|whatsapp|pinterest|telegram|google|play store|app store|apple store|payment|visa|mastercard|razorpay|paytm|footer) /;

const LOGO_WORD = /logo/i;

function extOf(url: string): string {
  const f = fileName(url);
  const m = /\.([a-z0-9]{2,5})$/.exec(f);
  return m ? m[1] : "";
}

/** Small bonus/penalty from the URL's extension (before the bytes are known). */
function extHint(url: string): number {
  switch (extOf(url)) {
    case "svg":
      return 25;
    case "png":
      return 12;
    case "webp":
      return 6;
    case "jpg":
    case "jpeg":
      return 0;
    case "ico":
      return -100; // ICO cannot be decoded here
    default:
      return 0;
  }
}

function sizesAttr(v: string | undefined): number | null {
  if (!v) return null;
  let best: number | null = null;
  for (const s of v.split(/\s+/)) {
    const m = /^(\d+)x(\d+)$/i.exec(s);
    if (m) best = Math.max(best ?? 0, Number(m[1]));
  }
  return best;
}

function jsonLdLogos(html: string): string[] {
  const out: string[] = [];
  const visit = (v: unknown, depth: number) => {
    if (depth > 10 || v == null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const x of v) visit(x, depth + 1);
      return;
    }
    const o = v as Record<string, unknown>;
    const types = ([] as unknown[]).concat(o["@type"] ?? []).map((t) => String(t).toLowerCase());
    const isOrg = types.some((t) => /organization|corporation|localbusiness|realestateagent|homeandconstructionbusiness|generalcontractor|brand/.test(t));
    if (isOrg && o.logo != null) {
      const logo = o.logo as unknown;
      if (typeof logo === "string") out.push(logo);
      else if (logo && typeof logo === "object" && !Array.isArray(logo)) {
        const l = logo as Record<string, unknown>;
        const u = l.url ?? l.contentUrl;
        if (typeof u === "string") out.push(u);
      }
    }
    for (const [k, x] of Object.entries(o)) if (k !== "@context") visit(x, depth + 1);
  };
  for (const b of parseJsonLdBlocks(html)) visit(b, 0);
  return out;
}

/** All logo candidates of a home page, best first, de-duplicated by URL. */
export function extractLogoCandidates(html: string, pageUrl: string): LogoCandidate[] {
  const found = new Map<string, LogoCandidate>();
  const add = (rawUrl: string | undefined, source: LogoSource, declaredSize: number | null, note: string, bonus = 0) => {
    const url = resolveUrl(rawUrl, pageUrl);
    if (!url) return;
    const hint = SOURCE_HINT[source] + extHint(url) + bonus + (declaredSize != null && declaredSize >= 200 ? 8 : 0);
    const prev = found.get(url);
    if (!prev || prev.hint < hint) found.set(url, { url, source, hint, declaredSize, note });
  };

  const header = headerRanges(html);
  const tags = findTags(html, ["img", "link", "meta", "source"]);
  let logoImgs = 0;
  for (const t of tags) {
    const a = t.attrs;
    if (t.name === "img") {
      const src = a.src && !a.src.startsWith("data:") ? a.src : (a["data-src"] ?? a["data-lazy-src"] ?? a["data-original"] ?? bestFromSrcset(a.srcset ?? a["data-srcset"])?.url);
      const resolved = src ? resolveUrl(src, pageUrl) : null;
      const text = words(a.alt, a.class, a.id, a.title, resolved ? new URL(resolved).pathname : src);
      const mentionsLogo = LOGO_WORD.test(`${a.alt ?? ""} ${a.class ?? ""} ${a.id ?? ""} ${src ?? ""}`);
      if (!mentionsLogo || NOT_OWN_LOGO.test(text)) continue;
      const w = Number(a.width) || null;
      const inHeader = inRanges(t.index, header);
      // The first logo image on the page is usually the site's own brand mark, even without a <header>.
      const bonus = logoImgs === 0 ? 10 : 0;
      logoImgs++;
      add(src, inHeader ? "header_img" : "img", w, inHeader ? "header <img> mentioning “logo”" : "<img> mentioning “logo”", bonus);
    } else if (t.name === "link") {
      const rel = (a.rel ?? "").toLowerCase().split(/\s+/);
      if (rel.includes("apple-touch-icon") || rel.includes("apple-touch-icon-precomposed")) add(a.href, "apple_touch_icon", sizesAttr(a.sizes) ?? 180, "apple-touch-icon");
      else if (rel.includes("icon") || rel.includes("mask-icon")) add(a.href, "icon", sizesAttr(a.sizes), `favicon${a.sizes ? ` ${a.sizes}` : ""}`);
    } else if (t.name === "meta") {
      const prop = (a.property ?? a.name ?? "").toLowerCase();
      if (prop === "og:image" || prop === "og:image:secure_url" || prop === "og:image:url") {
        const url = a.content;
        // og:image is normally a share banner; it only competes as a logo when its URL says "logo".
        add(url, "og_image", null, "og:image", url && LOGO_WORD.test(url) ? 30 : 0);
      }
    }
  }
  for (const u of jsonLdLogos(html)) add(u, "jsonld", null, "JSON-LD Organization.logo");
  // Conventional favicon location, when the page does not declare one.
  if (![...found.values()].some((c) => c.source === "icon")) {
    const fav = resolveUrl("/favicon.ico", pageUrl);
    if (fav) found.set(fav, { url: fav, source: "icon", hint: SOURCE_HINT.icon + extHint(fav), declaredSize: null, note: "/favicon.ico (convention)" });
  }
  return [...found.values()].filter((c) => c.hint > 0).sort((a, b) => b.hint - a.hint);
}

export type DownloadedLogo = LogoCandidate & { sourceFormat: string; width: number; height: number; hasAlpha: boolean };

/** Spec ranking after download: SVG (3) > PNG ≥ 200 px (2, transparent first) > others (1). */
export function logoTier(c: Pick<DownloadedLogo, "sourceFormat" | "width" | "height">): number {
  if (c.sourceFormat === "svg") return 3;
  if (c.sourceFormat === "png" && Math.max(c.width, c.height) >= 200) return 2;
  return 1;
}

/** Too small to be a usable logo. */
export function logoTooSmall(c: Pick<DownloadedLogo, "width" | "height">): boolean {
  return Math.max(c.width, c.height) < 64;
}

/** Wide, large photos (share banners) are not logos. */
export function looksLikeBanner(c: Pick<DownloadedLogo, "sourceFormat" | "width" | "height" | "hasAlpha" | "source">): boolean {
  return c.source === "og_image" && c.sourceFormat === "jpeg" && c.width >= 800 && c.height >= 400;
}

export function compareLogos(a: DownloadedLogo, b: DownloadedLogo): number {
  const t = logoTier(b) - logoTier(a);
  if (t) return t;
  const alpha = Number(b.hasAlpha) - Number(a.hasAlpha);
  if (alpha && logoTier(a) === 2) return alpha;
  const h = b.hint - a.hint;
  if (h) return h;
  return b.width * b.height - a.width * a.height;
}

/** The best usable downloaded logo, or null. */
export function pickBestLogo(list: DownloadedLogo[]): DownloadedLogo | null {
  const usable = list.filter((c) => !logoTooSmall(c) && !looksLikeBanner(c));
  return usable.sort(compareLogos)[0] ?? null;
}
