/**
 * Candidate discovery on an official developer page (pure, tested offline): og:image / twitter:image share images,
 * plus the YouTube videos the developer embeds on that page. Gallery <img> / JSON-LD images reuse the existing
 * extractor (src/lib/assets/images.ts) so the same people / stock / icon filters apply.
 */
import { findTags, resolveUrl } from "../assets/html";
import { youtubeId } from "../media";

/** og:image, og:image:secure_url and twitter:image, resolved against the page, de-duplicated, in page order. */
export function extractShareImages(html: string, pageUrl: string): string[] {
  const out: string[] = [];
  for (const t of findTags(html, ["meta"])) {
    const key = (t.attrs.property ?? t.attrs.name ?? "").toLowerCase();
    if (!["og:image", "og:image:url", "og:image:secure_url", "twitter:image", "twitter:image:src"].includes(key)) continue;
    const url = resolveUrl(t.attrs.content, pageUrl);
    if (url && /^https?:/i.test(url) && !out.includes(url)) out.push(url);
  }
  return out;
}

/** YouTube video ids embedded or linked on the page (iframe embeds, watch / youtu.be / shorts links). */
export function extractYoutubeIds(html: string, pageUrl: string): string[] {
  const ids: string[] = [];
  const add = (raw: string | undefined) => {
    const url = resolveUrl(raw, pageUrl);
    const id = url ? youtubeId(url) : null;
    if (id && /^[A-Za-z0-9_-]{11}$/.test(id) && !ids.includes(id)) ids.push(id);
  };
  for (const t of findTags(html, ["iframe", "a", "lite-youtube", "div"])) {
    if (t.name === "iframe") add(t.attrs.src ?? t.attrs["data-src"]);
    else if (t.name === "a") add(t.attrs.href);
    else {
      const vid = t.attrs.videoid ?? t.attrs["data-youtube-id"] ?? t.attrs["data-video-id"];
      if (vid && /^[A-Za-z0-9_-]{11}$/.test(vid) && !ids.includes(vid)) ids.push(vid);
    }
  }
  return ids;
}

/** Thumbnail URLs for a video, best first (maxresdefault is missing for some videos; hqdefault always exists). */
export function youtubeThumbUrls(id: string): string[] {
  return [`https://i.ytimg.com/vi/${id}/maxresdefault.jpg`, `https://i.ytimg.com/vi/${id}/hqdefault.jpg`];
}

/** A YouTube thumbnail URL (e.g. an OSM `image` tag) → its video id. */
export function youtubeIdFromThumb(url: string | null | undefined): string | null {
  const m = /^https?:\/\/(?:i\d?\.ytimg\.com|img\.youtube\.com)\/vi(?:_webp)?\/([A-Za-z0-9_-]{11})\//i.exec(url ?? "");
  return m ? m[1] : null;
}

/** "Generic" share images that are the same on every page of a site (logo banners): skip when seen on 2+ projects. */
export function isLikelySiteWideImage(url: string): boolean {
  return /(?:^|[/_-])(logo|favicon|default|share|social|og-?image|placeholder|banner-?default)(?:[._-]|$)/i.test(url.split("?")[0].split("/").pop() ?? "");
}

/**
 * Next.js image-optimizer URLs (/_next/image?url=…&w=…) → the original image URL they wrap. Sites often disallow
 * /_next/ in robots.txt while allowing the original upload path; the original is then requested (robots.txt of
 * ITS host is checked as usual). Null when the URL is not an optimizer URL.
 */
export function unwrapNextImage(url: string, pageUrl: string): string | null {
  try {
    const u = new URL(url);
    if (!/\/_next\/image\/?$/.test(u.pathname)) return null;
    const inner = u.searchParams.get("url");
    if (!inner) return null;
    const r = new URL(inner, pageUrl);
    return r.protocol === "https:" || r.protocol === "http:" ? r.toString() : null;
  } catch {
    return null;
  }
}
