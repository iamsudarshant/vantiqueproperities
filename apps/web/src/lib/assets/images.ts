/**
 * Project images on an official developer page (pure; no I/O): discovery, classification and skip rules.
 *
 *  - Sources: <img> (src, lazy-load data-* attributes, srcset → widest), <picture><source srcset>, and
 *    JSON-LD `image` / `photo` (string, array or ImageObject).
 *  - Classification by keywords in the URL, file name, alt, title and class:
 *      floor_plan · layout_plan · location_map · site_photo · amenity · elevation · else other
 *  - Skipped (and recorded): icons/logos/UI graphics, likely people photos, watermarked stock photos, tiny images.
 */
import { bestFromSrcset, fileName, findTags, intAttr, parseJsonLdBlocks, resolveUrl, words } from "./html";

export type ImageAssetType = "elevation" | "amenity" | "floor_plan" | "layout_plan" | "site_photo" | "location_map" | "other";
export const IMAGE_ASSET_TYPES: ImageAssetType[] = ["elevation", "amenity", "floor_plan", "layout_plan", "site_photo", "location_map", "other"];

export type ImageCandidate = {
  url: string;
  alt: string;
  title: string;
  cls: string;
  from: "img" | "source" | "jsonld";
  declaredWidth: number | null;
  declaredHeight: number | null;
};

export type SkipDecision = "skipped_people" | "skipped_stock" | "skipped_icon" | "skipped_small" | "skipped_type";

/** Minimum size of a project image (longest side, px). */
export const MIN_IMAGE_PX = 300;
/** Minimum shorter side (px): thinner strips are badges, buttons or dividers, not project photos. */
export const MIN_SHORT_SIDE_PX = 200;

const STOCK = / (?:shutterstock|istock|istockphoto|getty|gettyimages|adobestock|adobe stock|stock photo|stockphoto|depositphotos|dreamstime|123rf|freepik|pexels|unsplash|pixabay|alamy|bigstock|stocksy) /;
const PEOPLE =
  / (?:team|teams|people|person|persons|family|families|couple|couples|model|models|man|men|woman|women|lady|ladies|girl|girls|boy|boys|portrait|testimonial|testimonials|customer|customers|director|directors|chairman|ceo|founder|founders|leadership|employee|employees|selfie|face|faces|avatar|happy|smiling|senior citizen) /;
const ICON =
  / (?:logo|logos|icon|icons|favicon|sprite|spinner|loader|loading|placeholder|blank|pixel|spacer|arrow|arrows|close|menu|hamburger|search|button|btn|badge|rating|star|stars|qr|qrcode|qr code|whatsapp|facebook|instagram|twitter|linkedin|youtube|pinterest|telegram|call|phone|email|mail|map pin|marker|bullet|tick|check|award|awards|partner|partners|bank|banks|rera|maharera|emi|download|brochure icon|footer|navbar|nav|app store|appstore|play store|playstore|google play|google pay|gpay|paytm|upi|payment|payments|bg|background|backgrounds|pattern|texture|overlay|shape|shapes|vector|ornament|separator) /;

const TYPE_RULES: [ImageAssetType, RegExp][] = [
  ["floor_plan", / (?:floor ?plans?|floorplans?|unit ?plans?|typical ?floor|typ ?floor|flat ?plans?|apartment ?plans?|[1-5] ?(?:bhk|rk) ?plans?|plan [1-5] ?bhk|isometric|2d plan|3d plan|unit layout|carpet ?plan) /],
  ["layout_plan", / (?:layout|layouts|master ?plan|masterplan|site ?plan|siteplan|site layout|project layout|layout plan|land ?plan|key ?plan|keyplan|podium plan|parking plan) /],
  ["location_map", / (?:location ?map|locationmap|location|route ?map|connectivity|vicinity|map|maps|google map|neighbourhood|neighborhood|landmarks?) /],
  ["site_photo", / (?:site ?photos?|actual ?(?:site|photo|image)s?|construction|under construction|progress|current ?status|work ?in ?progress|wip|site ?visit|on ?site|live ?site|site ?progress|drone|actual) /],
  ["amenity", / (?:amenit\w*|club ?house|clubhouse|pool|swimming|gym|gymnasium|fitness|garden|gardens|playground|play ?area|kids|jogging|jogging track|track|lobby|reception|yoga|meditation|podium|sky ?deck|deck|banquet|party ?hall|multipurpose|spa|sauna|jacuzzi|court|courts|tennis|badminton|basketball|cricket|squash|indoor games|games|library|lounge|terrace|cafe|cafeteria|creche|amphitheatre|amphitheater|landscape|landscaping|walkway|cabana|barbecue|bbq|theatre|theater|cinema|steam) /],
  ["elevation", / (?:elevation|elevations|facade|fa ade|exterior|exteriors|tower|towers|building|buildings|aerial|birds eye|bird s eye|night view|day view|perspective|render|rendering|rendered|artist s impression|artistic impression|front view|project view|hero|banner|overview|skyline|entrance|gate) /],
];

/** Keyword classification (first matching rule wins; order above is deliberate: plans and maps before photos). */
export function classifyImage(c: Pick<ImageCandidate, "url" | "alt" | "title" | "cls">): ImageAssetType {
  const text = words(c.alt, c.title, c.cls, pathOf(c.url));
  for (const [type, re] of TYPE_RULES) if (re.test(text)) return type;
  return "other";
}

function pathOf(url: string): string {
  try {
    return decodeURIComponent(new URL(url).pathname);
  } catch {
    return url;
  }
}

/** Why this candidate is skipped before download, or null to download it. */
export function skipBeforeDownload(c: ImageCandidate): { decision: SkipDecision; reason: string } | null {
  const text = words(c.alt, c.title, c.cls, pathOf(c.url));
  const stock = STOCK.exec(text);
  if (stock) return { decision: "skipped_stock", reason: `stock-photo keyword “${stock[0].trim()}”` };
  const people = PEOPLE.exec(text);
  if (people) return { decision: "skipped_people", reason: `people keyword “${people[0].trim()}”` };
  const icon = ICON.exec(text);
  if (icon) return { decision: "skipped_icon", reason: `icon/UI keyword “${icon[0].trim()}”` };
  const ext = /\.([a-z0-9]{2,5})$/.exec(fileName(c.url))?.[1];
  if (ext && ["svg", "gif", "ico", "bmp", "pdf", "mp4", "webm"].includes(ext)) return { decision: "skipped_type", reason: `.${ext} is not a project photo/plan format` };
  const w = c.declaredWidth;
  const h = c.declaredHeight;
  if (w != null && h != null && Math.max(w, h) < MIN_IMAGE_PX) return { decision: "skipped_small", reason: `declared ${w}×${h} px (< ${MIN_IMAGE_PX})` };
  return null;
}

/** After download: real dimensions. */
export function skipAfterDownload(width: number, height: number): { decision: SkipDecision; reason: string } | null {
  if (Math.max(width, height) < MIN_IMAGE_PX) return { decision: "skipped_small", reason: `${width}×${height} px (< ${MIN_IMAGE_PX})` };
  if (Math.min(width, height) < MIN_SHORT_SIDE_PX) return { decision: "skipped_small", reason: `${width}×${height} px (shorter side < ${MIN_SHORT_SIDE_PX})` };
  return null;
}

function jsonLdImages(html: string): { url: string; caption: string; width: number | null; height: number | null }[] {
  const out: { url: string; caption: string; width: number | null; height: number | null }[] = [];
  const take = (v: unknown, caption = "") => {
    if (typeof v === "string") out.push({ url: v, caption, width: null, height: null });
    else if (Array.isArray(v)) for (const x of v) take(x, caption);
    else if (v && typeof v === "object") {
      const o = v as Record<string, unknown>;
      const u = o.contentUrl ?? o.url;
      if (typeof u === "string") {
        out.push({
          url: u,
          caption: String(o.caption ?? o.name ?? o.description ?? caption ?? ""),
          width: intAttr(String(o.width ?? "")),
          height: intAttr(String(o.height ?? "")),
        });
      }
    }
  };
  const visit = (v: unknown, depth: number) => {
    if (depth > 10 || v == null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const x of v) visit(x, depth + 1);
      return;
    }
    const o = v as Record<string, unknown>;
    const types = ([] as unknown[]).concat(o["@type"] ?? []).map((t) => String(t).toLowerCase());
    // Organization logos are not project images.
    const isOrg = types.some((t) => /organization|corporation/.test(t));
    if (!isOrg) {
      if (o.image != null) take(o.image, String(o.name ?? ""));
      if (o.photo != null) take(o.photo, String(o.name ?? ""));
    }
    if (types.includes("imageobject")) take(o);
    for (const [k, x] of Object.entries(o)) if (k !== "@context" && k !== "image" && k !== "photo" && k !== "logo") visit(x, depth + 1);
  };
  for (const b of parseJsonLdBlocks(html)) visit(b, 0);
  return out;
}

/** All image candidates on a page, in document order, de-duplicated by URL. */
export function extractImageCandidates(html: string, pageUrl: string): ImageCandidate[] {
  const out = new Map<string, ImageCandidate>();
  const add = (raw: string | undefined, c: Omit<ImageCandidate, "url">) => {
    const url = resolveUrl(raw, pageUrl);
    if (!url || out.has(url)) return;
    out.set(url, { url, ...c });
  };
  for (const t of findTags(html, ["img", "source"])) {
    const a = t.attrs;
    if (t.name === "img") {
      const set = bestFromSrcset(a["data-srcset"] ?? a.srcset);
      const lazy = a["data-src"] ?? a["data-lazy-src"] ?? a["data-original"] ?? a["data-lazy"] ?? a["data-bg"];
      const src = set?.url ?? (lazy || (a.src && !a.src.startsWith("data:") ? a.src : undefined));
      add(src, {
        alt: a.alt ?? "", title: a.title ?? "", cls: `${a.class ?? ""} ${a.id ?? ""}`.trim(), from: "img",
        declaredWidth: set?.width ?? intAttr(a.width), declaredHeight: set?.width ? null : intAttr(a.height),
      });
    } else {
      const set = bestFromSrcset(a["data-srcset"] ?? a.srcset);
      if (set && !/^image\/svg/i.test(a.type ?? "")) add(set.url, { alt: "", title: "", cls: "", from: "source", declaredWidth: set.width, declaredHeight: null });
    }
  }
  for (const j of jsonLdImages(html)) add(j.url, { alt: j.caption, title: "", cls: "", from: "jsonld", declaredWidth: j.width, declaredHeight: j.height });
  return [...out.values()];
}

/**
 * The primary elevation among a project's assets: elevations only; MahaRERA (official_regulatory) before builder
 * images, display-approved before not, then the largest. Rejected assets never qualify.
 */
export function choosePrimary<T extends { id: number; assetType: string | null; rights: string; displayApproved: boolean; reviewStatus: string; width: number | null; height: number | null }>(
  assets: T[],
): T | null {
  const rank = (r: string) => (r === "official_regulatory" ? 2 : r === "official_builder" ? 1 : 0);
  const els = assets.filter((a) => a.assetType === "elevation" && a.reviewStatus !== "rejected");
  els.sort(
    (a, b) =>
      rank(b.rights) - rank(a.rights) ||
      Number(b.displayApproved) - Number(a.displayApproved) ||
      (b.width ?? 0) * (b.height ?? 0) - (a.width ?? 0) * (a.height ?? 0) ||
      a.id - b.id,
  );
  return els[0] ?? null;
}
