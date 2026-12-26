/**
 * Small, dependency-free HTML helpers for asset discovery (pure; no I/O).
 */
import { decodeEntities, parseJsonLdBlocks } from "../enrich/extract";

export { parseJsonLdBlocks };

export type Tag = { name: string; attrs: Record<string, string>; index: number };

/** Attributes of one start tag (names lower-cased, values entity-decoded). */
export function parseAttrs(tagSource: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const body = tagSource.replace(/^<\s*[a-z0-9:-]+/i, "").replace(/\/?\s*>$/, "");
  const re = /([^\s"'=<>`/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body))) {
    const name = m[1].toLowerCase();
    if (name in attrs) continue;
    attrs[name] = decodeEntities(m[2] ?? m[3] ?? m[4] ?? "").trim();
  }
  return attrs;
}

/** Start tags with the given names, in document order. Comments, scripts and styles are ignored. */
export function findTags(html: string, names: string[]): Tag[] {
  const clean = html
    .replace(/<!--[\s\S]*?-->/g, (s) => " ".repeat(s.length))
    .replace(/<(script|style|noscript|template)\b[\s\S]*?<\/\1\s*>/gi, (s, n: string) => (n.toLowerCase() === "noscript" ? s : " ".repeat(s.length)));
  const re = new RegExp(`<(${names.join("|")})\\b[^>]*>`, "gi");
  const out: Tag[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(clean))) out.push({ name: m[1].toLowerCase(), attrs: parseAttrs(m[0]), index: m.index });
  return out;
}

/** [start, end) ranges of <header> elements and elements whose id/class mentions header / navbar / masthead. */
export function headerRanges(html: string): [number, number][] {
  const out: [number, number][] = [];
  const re = /<header\b[\s\S]*?<\/header\s*>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) out.push([m.index, m.index + m[0].length]);
  // A div/nav with a header-like id or class: count the next 6 KB as "header".
  const re2 = /<(?:div|nav|section)\b[^>]*\b(?:id|class)\s*=\s*["'][^"']*\b(?:header|navbar|masthead|site-branding|top-bar|topbar|brand)\b[^"']*["'][^>]*>/gi;
  while ((m = re2.exec(html))) out.push([m.index, m.index + 6000]);
  return out;
}

export function inRanges(i: number, ranges: [number, number][]): boolean {
  return ranges.some(([a, b]) => i >= a && i < b);
}

/** Resolve an attribute URL against the page, http(s) only, fragment removed (query kept: CDNs use it for sizing). */
export function resolveUrl(href: string | undefined, base: string): string | null {
  if (!href) return null;
  const h = href.trim();
  if (!h || h.startsWith("data:") || h.startsWith("blob:") || h.startsWith("javascript:")) return null;
  try {
    const u = new URL(h, base);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    if (u.username || u.password) return null;
    u.hash = "";
    const s = u.toString();
    return s.length <= 1000 ? s : null;
  } catch {
    return null;
  }
}

/** The widest entry of a srcset ("a.jpg 480w, b.jpg 1200w" or "a.jpg 1x, b.jpg 2x"). */
export function bestFromSrcset(srcset: string | undefined): { url: string; width: number | null } | null {
  if (!srcset) return null;
  let best: { url: string; width: number | null; score: number } | null = null;
  for (const part of srcset.split(/,\s+(?=\S)/)) {
    const [url, desc] = part.trim().split(/\s+/);
    if (!url) continue;
    let width: number | null = null;
    let score = 1;
    if (desc && /^\d+w$/i.test(desc)) {
      width = Number(desc.slice(0, -1));
      score = width;
    } else if (desc && /^\d+(?:\.\d+)?x$/i.test(desc)) score = Number(desc.slice(0, -1)) * 1000;
    if (!best || score > best.score) best = { url, width, score };
  }
  return best ? { url: best.url, width: best.width } : null;
}

/** File name of a URL, decoded and lower-cased (e.g. "tower-a-elevation.jpg"). */
export function fileName(url: string): string {
  try {
    const p = new URL(url).pathname;
    return decodeURIComponent(p.slice(p.lastIndexOf("/") + 1)).toLowerCase();
  } catch {
    return "";
  }
}

/** Lower-case words of the given strings (non-alphanumerics → spaces; camelCase split). */
export function words(...parts: (string | null | undefined)[]): string {
  return ` ${parts
    .filter(Boolean)
    .join(" ")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .replace(/%20/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()} `;
}

export function intAttr(v: string | undefined): number | null {
  if (!v) return null;
  const m = /^\s*(\d{1,5})(?:px)?\s*$/i.exec(v);
  return m ? Number(m[1]) : null;
}
