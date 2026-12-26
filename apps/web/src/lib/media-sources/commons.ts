/**
 * Wikimedia Commons / Wikidata parsing (pure functions, tested offline).
 *
 * robots.txt of commons.wikimedia.org and www.wikidata.org disallows /w/ (api.php), /api/ and /wiki/Special: for all
 * user agents, and query.wikidata.org disallows /sparql. We therefore use ONLY the ordinary article pages that
 * robots.txt allows: the Wikidata item page (/wiki/Q123: its P18 "image" statement), the Commons category page
 * (/wiki/Category:X: its gallery) and the Commons file page (/wiki/File:X: the machine-readable licence block
 * `licensetpl_*` and the author row). Image bytes come from upload.wikimedia.org (robots.txt allows it).
 */
import { createHash } from "node:crypto";

const decodeEntities = (s: string) =>
  s
    .replace(/&#95;/g, "_")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&nbsp;/g, " ");

const stripTags = (s: string) => decodeEntities(s.replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();

/**
 * Normalise a Commons file reference to its canonical title without the "File:" prefix, spaces as underscores:
 * "File:A b.jpg", "A b.jpg", "https://commons.wikimedia.org/wiki/File:A_b.jpg" → "A_b.jpg". Null for categories / others.
 */
export function commonsFileName(ref: string | null | undefined): string | null {
  let s = (ref ?? "").trim();
  if (!s) return null;
  const m = /commons\.wikimedia\.org\/wiki\/(.+)$/i.exec(s);
  if (m) s = m[1].split(/[?#]/)[0];
  try {
    s = decodeURIComponent(s);
  } catch {
    /* keep as is */
  }
  s = s.replace(/^(File|Image):/i, "").replace(/ /g, "_");
  if (/^Category:/i.test(s) || /^https?:/i.test(s) || !/\.(jpe?g|png|webp|tiff?|gif)$/i.test(s)) return null;
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** "Category:Antilia" (OSM wikimedia_commons tag) → "Antilia". */
export function commonsCategoryName(ref: string | null | undefined): string | null {
  const m = /^\s*Category:(.+)$/i.exec(ref ?? "");
  return m ? m[1].trim().replace(/ /g, "_") : null;
}

export const commonsFilePageUrl = (name: string) => `https://commons.wikimedia.org/wiki/File:${encodeURIComponent(name).replace(/%2C/g, ",")}`;
export const commonsCategoryUrl = (name: string) => `https://commons.wikimedia.org/wiki/Category:${encodeURIComponent(name).replace(/%2C/g, ",")}`;

/** The original file on upload.wikimedia.org (MediaWiki hashed path: md5 of the title). */
export function commonsUploadUrl(name: string): string {
  const md5 = createHash("md5").update(name, "utf8").digest("hex");
  return `https://upload.wikimedia.org/wikipedia/commons/${md5[0]}/${md5.slice(0, 2)}/${encodeURIComponent(name)}`;
}

export const wikidataItemUrl = (qid: string) => `https://www.wikidata.org/wiki/${qid}`;

/** Q-ids from text (an evidence JSON blob, a Wikidata URL, an OSM `wikidata` tag "Q1;Q2"). */
export function qidsIn(text: string | null | undefined): string[] {
  return [...new Set((text ?? "").match(/\bQ[1-9]\d{0,11}\b/g) ?? [])];
}

/** File names of the P18 ("image") statement on a Wikidata item page. */
export function parseWikidataP18(html: string): string[] {
  const start = html.search(/\bid="P18"/);
  if (start < 0) return [];
  const rest = html.slice(start);
  // The statement group ends where the next one starts (each group is a div.wikibase-statementgroupview).
  const next = rest.slice(1).search(/class="wikibase-statementgroupview"/);
  const block = next >= 0 ? rest.slice(0, next + 1) : rest.slice(0, 20_000);
  const names = new Set<string>();
  for (const m of block.matchAll(/commons\.wikimedia\.org\/wiki\/File:([^"'#?<>\s]+)/g)) {
    const n = commonsFileName(`File:${m[1]}`);
    if (n) names.add(n);
  }
  return [...names];
}

/** File names shown in a Commons category page's gallery (files only, not sub-categories). */
export function parseCategoryFiles(html: string, max = 8): string[] {
  const start = html.indexOf('id="mw-category-media"');
  const block = start >= 0 ? html.slice(start) : html;
  const names: string[] = [];
  for (const m of block.matchAll(/href="\/wiki\/File:([^"#?]+)"/g)) {
    const n = commonsFileName(`File:${m[1]}`);
    if (n && !names.includes(n)) names.push(n);
    if (names.length >= max) break;
  }
  return names;
}

export type CommonsFileInfo = {
  licenceShort: string | null;
  licenceUrl: string | null;
  /** Every licence block on the page (multi-licensed files list several, e.g. GFDL + CC BY-SA). */
  licences: { short: string | null; url: string | null }[];
  attributionRequired: boolean;
  /** The attribution text the uploader asked for (licensetpl_attr), else the Author row. */
  author: string | null;
  originalUrl: string | null;
  width: number | null;
  height: number | null;
};

function spanText(html: string, cls: string): string | null {
  // class names are written with &#95; for "_" in Commons' HTML; accept both. The licensetpl_* values are short
  // hidden spans; the element may contain markup (links), so read up to its own closing tag and never past the
  // next licensetpl_* field, then cap the length (an unclosed span must not swallow the licence text).
  const re = new RegExp(`class="licensetpl(?:_|&#95;)${cls}"[^>]*>([\\s\\S]*?)</(?:span|div)>`, "i");
  const m = re.exec(html);
  if (!m) return null;
  const inner = m[1].split(/class="licensetpl/i)[0].replace(/<[^>]*$/, "");
  const text = stripTags(inner);
  return text ? text.slice(0, 300) : null;
}

/** Licence, author and original URL from a Commons file page (first licence block wins). */
export function parseCommonsFilePage(html: string): CommonsFileInfo {
  const author =
    spanText(html, "attr") ??
    (() => {
      const m = /id="fileinfotpl(?:_|&#95;)aut"[^>]*>[\s\S]*?<\/td>\s*<td[^>]*>([\s\S]*?)<\/td>/i.exec(html);
      return m ? stripTags(m[1]).slice(0, 300) || null : null;
    })();
  const orig = /href="(https:\/\/upload\.wikimedia\.org\/wikipedia\/commons\/[0-9a-f]\/[0-9a-f]{2}\/[^"?]+)/i.exec(html);
  const dims = /(\d[\d,]*)\s*[×x]\s*(\d[\d,]*)\s*pixels/i.exec(html);
  return {
    licenceShort: spanText(html, "short"),
    licenceUrl: spanText(html, "link"),
    licences: html
      .split(/class="licensetpl(?:_|&#95;)wrapper"/i)
      .slice(1)
      .map((block) => ({ short: spanText(block, "short"), url: spanText(block, "link") }))
      .filter((l) => l.short || l.url),
    attributionRequired: spanText(html, "attr_req") !== "false",
    author,
    originalUrl: orig ? decodeEntities(orig[1]) : null,
    width: dims ? Number(dims[1].replace(/,/g, "")) : null,
    height: dims ? Number(dims[2].replace(/,/g, "")) : null,
  };
}

/** Commons thumbnail widths served by upload.wikimedia.org without on-demand rendering limits. */
const THUMB_WIDTH = 1280;

/**
 * A 1280 px rendition (thumb path) when the original is wider, so a 20-50 MB camera original is not downloaded.
 * Null when the original is small enough (use the original) or the format has no JPEG/PNG thumb.
 */
export function commonsThumbUrl(name: string, originalWidth: number | null): string | null {
  if (originalWidth != null && originalWidth <= THUMB_WIDTH) return null;
  if (!/\.(jpe?g|png|webp)$/i.test(name)) return null;
  const md5 = createHash("md5").update(name, "utf8").digest("hex");
  const enc = encodeURIComponent(name);
  return `https://upload.wikimedia.org/wikipedia/commons/thumb/${md5[0]}/${md5.slice(0, 2)}/${enc}/${THUMB_WIDTH}px-${enc}`;
}
