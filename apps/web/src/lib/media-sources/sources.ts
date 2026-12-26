import "server-only";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { isPortalHost } from "../assets/download";
import { classifyImage, extractImageCandidates, skipBeforeDownload } from "../assets/images";
import { sourceNameFor } from "../assets/run-logos";
import { siteHost } from "../enrich/fetcher";
import { publicUrl, storageMode } from "../storage";
import type { SourceClient } from "./client";
import {
  commonsCategoryName, commonsCategoryUrl, commonsFileName, commonsFilePageUrl, commonsThumbUrl, parseCategoryFiles, parseCommonsFilePage,
  parseWikidataP18, wikidataItemUrl,
} from "./commons";
import { extractShareImages, extractYoutubeIds, isLikelySiteWideImage, unwrapNextImage, youtubeIdFromThumb, youtubeThumbUrls } from "./discover";
import { attributionLine, classifyLicence } from "./licence";
import type { OsmImageTags } from "./osm-tags";
import { extractPdfImages } from "./pdf";
import type { Draft, MediaSource, ProjectCtx, Refusal, SourceOutcome } from "./types";

/**
 * Per-source discovery for one project. Each function returns candidate images (Drafts) and refusals (licence,
 * robots, policy) without downloading any image; downloads happen only in --apply (run.ts).
 */

export type SourceEnv = {
  client: SourceClient;
  osmTags: Map<string, OsmImageTags>;
  /** Official pages fetched once per run and shared by developer_site and developer_youtube. */
  pageCache: Map<string, { ok: true; html: string; finalUrl: string } | { ok: false; reason: string }>;
  maxPerProject: number;
  mapillaryToken: string | null;
};

/** Lower-cased host of an image URL without "www.", or null. */
function imageHostOf(url: string): string | null {
  try {
    return siteHost(url);
  } catch {
    return null;
  }
}

/** True when `host` is the approved site's host or one of its subdomains (e.g. cdn.<site>, images.<site>). */
export function onSiteHost(host: string, site: string): boolean {
  const h = host.toLowerCase().replace(/^www\./, "");
  const s = site.toLowerCase().replace(/^www\./, "");
  return !!s && (h === s || h.endsWith(`.${s}`));
}

const outcome = (source: MediaSource, drafts: Draft[], refused: Refusal[], noneNote: string): SourceOutcome => ({
  source, drafts, refused,
  status: drafts.length ? "hit" : refused.length ? "skipped" : "none",
  note: drafts.length ? `${drafts.length} candidate(s)` : refused.length ? refused[0].reason : noneNote,
});

async function page(env: SourceEnv, url: string) {
  const hit = env.pageCache.get(url);
  if (hit) return hit;
  const r = await env.client.assets.getHtml(url);
  const v = r.ok ? ({ ok: true, html: r.body, finalUrl: r.finalUrl } as const) : ({ ok: false, reason: r.reason } as const);
  env.pageCache.set(url, v);
  return v;
}

/* ---------- 1. Developer website: og:image + gallery / JSON-LD images on the approved matched page ---------- */

export async function developerSite(p: ProjectCtx, env: SourceEnv): Promise<SourceOutcome> {
  if (!p.pages.length) return { source: "developer_site", status: "not_applicable", note: "no approved developer page matched to this project", drafts: [], refused: [] };
  const drafts: Draft[] = [];
  const refused: Refusal[] = [];
  const seen = new Set<string>();
  for (const w of p.pages) {
    let samesite = false;
    try {
      samesite = siteHost(w.url) === w.siteHost;
    } catch {
      samesite = false;
    }
    const base = { projectId: p.id, source: "developer_site" as const, matchBasis: "approved_fact_page", matchRef: w.url, pageUrl: w.url };
    if (!samesite) {
      refused.push({ ...base, imageUrl: null, reason: `page is not on the approved site ${w.siteHost}` });
      continue;
    }
    const pg = await page(env, w.url);
    if (!pg.ok) {
      refused.push({ ...base, imageUrl: null, reason: `page not fetched: ${pg.reason}` });
      continue;
    }
    const share = extractShareImages(pg.html, pg.finalUrl).map((url) => ({ url, alt: "", title: "", cls: "og:image", from: "img" as const, declaredWidth: null, declaredHeight: null }));
    for (const c0 of [...share, ...extractImageCandidates(pg.html, pg.finalUrl)]) {
      const c = { ...c0, url: unwrapNextImage(c0.url, pg.finalUrl) ?? c0.url };
      if (seen.has(c.url)) continue;
      seen.add(c.url);
      if (isPortalHost(c.url)) {
        refused.push({ ...base, pageUrl: pg.finalUrl, imageUrl: c.url, reason: "listing portal / social network host (policy_excluded)" });
        continue;
      }
      const pre = skipBeforeDownload(c);
      if (pre) continue; // icons, people, stock, small, SVG/GIF: same filters as assets:project-images (not reported per image)
      const isShare = c.cls === "og:image";
      if (isShare && isLikelySiteWideImage(c.url)) continue;
      if (drafts.length >= env.maxPerProject) break;
      const t = classifyImage(c);
      // The owner's attestation covers images the developer serves from its OWN site. An image embedded from another
      // host (stock CDN, bank / partner banner, another developer's assets) is queued for editor review instead, with
      // the image host recorded in the source name.
      const imageHost = imageHostOf(c.url);
      const ownHost = !!imageHost && onSiteHost(imageHost, w.siteHost);
      drafts.push({
        ...base, pageUrl: pg.finalUrl, imageUrl: c.url, title: c.alt || c.title || null,
        matchConfidence: ownHost ? 0.9 : 0.6, assetType: isShare && t === "other" ? "elevation" : t,
        licence: null, licenceUrl: null, author: w.siteLabel, attribution: `© ${w.siteLabel}`, rightsHolder: w.siteLabel,
        sourceName: ownHost ? sourceNameFor(w.siteLabel, w.siteHost) : `${sourceNameFor(w.siteLabel, w.siteHost)} (image served from ${imageHost ?? "unknown host"}: review rights)`.slice(0, 200),
        proposedRights: "official_builder", publishDirect: ownHost,
        developerId: p.developerId, siteId: w.siteId,
      });
    }
  }
  return outcome("developer_site", drafts, refused, "no new image on the approved page(s)");
}

/* ---------- 2. YouTube thumbnails of videos the developer embeds on its own page (or an OSM image tag) ---------- */

export async function developerYoutube(p: ProjectCtx, env: SourceEnv): Promise<SourceOutcome> {
  const drafts: Draft[] = [];
  const refused: Refusal[] = [];
  const ids = new Map<string, { basis: string; ref: string; pageUrl: string | null; holder: string; siteId: number | null }>();
  for (const w of p.pages) {
    const pg = await page(env, w.url);
    if (!pg.ok) continue;
    for (const id of extractYoutubeIds(pg.html, pg.finalUrl)) if (!ids.has(id)) ids.set(id, { basis: "embedded_on_approved_page", ref: pg.finalUrl, pageUrl: pg.finalUrl, holder: w.siteLabel, siteId: w.siteId });
  }
  // A video referenced only by an OSM image tag has an unknown channel owner: proposing it as `official_builder`
  // would record developer permission that was never established, so it is reported as refused (not queued) until
  // the same video is found embedded on the developer's approved page.
  for (const o of p.osm) {
    const id = youtubeIdFromThumb(env.osmTags.get(o.ref)?.image);
    if (id && !ids.has(id)) {
      refused.push({
        projectId: p.id, source: "developer_youtube", imageUrl: youtubeThumbUrls(id)[0] ?? null, pageUrl: `https://www.youtube.com/watch?v=${id}`,
        matchBasis: "osm_element_image_tag", matchRef: `https://www.openstreetmap.org/${o.ref}`,
        reason: "video referenced by an OSM tag only: channel owner not established (not on the developer's approved page)",
      });
    }
  }
  if (!ids.size) {
    return refused.length
      ? outcome("developer_youtube", drafts, refused, "no embedded official video")
      : { source: "developer_youtube", status: p.pages.length || p.osm.length ? "none" : "not_applicable", note: "no embedded official video", drafts, refused };
  }
  for (const [id, m] of ids) {
    if (drafts.length >= Math.min(3, env.maxPerProject)) break;
    const [first, ...rest] = youtubeThumbUrls(id);
    drafts.push({
      projectId: p.id, source: "developer_youtube", matchBasis: m.basis, matchRef: m.ref, matchConfidence: m.basis === "embedded_on_approved_page" ? 0.8 : 0.6,
      imageUrl: first, fallbackUrls: rest, pageUrl: m.pageUrl, title: `YouTube video ${id}`, assetType: "other",
      licence: null, licenceUrl: null, author: m.holder, attribution: `© ${m.holder} (YouTube video thumbnail)`, rightsHolder: m.holder,
      sourceName: `YouTube thumbnail of video ${id} (${m.basis.replace(/_/g, " ")})`, proposedRights: "official_builder", publishDirect: false,
      developerId: p.developerId, siteId: m.siteId,
    });
  }
  return outcome("developer_youtube", drafts, refused, "no embedded official video");
}

/* ---------- 3. Brochure PDFs already stored in the app ---------- */

async function readStored(key: string): Promise<Buffer | null> {
  if (storageMode() === "local") return readFile(path.join(process.cwd(), "public", "uploads", key)).catch(() => null);
  const res = await fetch(publicUrl(key)).catch(() => null);
  return res && res.ok ? Buffer.from(await res.arrayBuffer()) : null;
}

export async function brochurePdf(p: ProjectCtx, env: SourceEnv, opts: { extract: boolean }): Promise<SourceOutcome> {
  if (!p.brochures.length) return { source: "brochure_pdf", status: "not_applicable", note: "no brochure PDF stored for this project", drafts: [], refused: [] };
  const drafts: Draft[] = [];
  const refused: Refusal[] = [];
  for (const b of p.brochures) {
    const url = publicUrl(b.storageKey);
    const base = { projectId: p.id, source: "brochure_pdf" as const, matchBasis: "brochure_attached", matchRef: `media #${b.mediaId}`, pageUrl: url };
    if (!opts.extract) {
      // Dry run: report the brochure as a candidate source without decoding it.
      refused.push({ ...base, imageUrl: url, reason: "dry run: brochure images are extracted only with --apply" });
      continue;
    }
    const buf = await readStored(b.storageKey);
    if (!buf) {
      refused.push({ ...base, imageUrl: url, reason: "stored brochure file not readable" });
      continue;
    }
    const imgs = await extractPdfImages(buf, { maxImages: env.maxPerProject }).catch((e) => {
      refused.push({ ...base, imageUrl: url, reason: `PDF not decoded: ${e instanceof Error ? e.message : String(e)}` });
      return [];
    });
    for (const im of imgs) {
      drafts.push({
        ...base, imageUrl: `${url}#page=${im.page}&image=${im.index}`, title: `Brochure page ${im.page}, image ${im.index}`, matchConfidence: 0.85, assetType: "other",
        licence: null, licenceUrl: null, author: null, attribution: "© Developer (project brochure)", rightsHolder: "Developer (project brochure)",
        sourceName: `Brochure PDF (media #${b.mediaId})`, proposedRights: "official_builder", publishDirect: false, developerId: p.developerId, bytes: im.body,
      });
    }
  }
  return { ...outcome("brochure_pdf", drafts, refused, "no large embedded image in the brochure"), status: drafts.length ? "hit" : refused.length ? "skipped" : "none" };
}

/* ---------- 4. Wikimedia Commons via OSM tags (image / wikimedia_commons / wikidata) and Wikidata P18 ---------- */

export async function wikimediaCommons(p: ProjectCtx, env: SourceEnv): Promise<SourceOutcome> {
  const files = new Map<string, { basis: string; ref: string; score: number }>();
  const categories: { name: string; basis: string; ref: string; score: number }[] = [];
  const qids = new Map<string, { basis: string; score: number }>();
  for (const w of p.wikidata) qids.set(w.qid, { basis: w.basis, score: w.score });
  for (const o of p.osm) {
    const t = env.osmTags.get(o.ref);
    if (!t) continue;
    const ref = `https://www.openstreetmap.org/${o.ref}`;
    const f1 = commonsFileName(t.image);
    if (f1) files.set(f1, { basis: "osm_element_image_tag", ref, score: o.score });
    const f2 = commonsFileName(t.wikimedia_commons);
    if (f2) files.set(f2, { basis: "osm_element_commons_tag", ref, score: o.score });
    const cat = commonsCategoryName(t.wikimedia_commons);
    if (cat) categories.push({ name: cat, basis: "osm_element_commons_category", ref, score: o.score });
    for (const q of (t.wikidata ?? "").split(";").map((s) => s.trim()).filter((s) => /^Q\d+$/.test(s))) if (!qids.has(q)) qids.set(q, { basis: "osm_element_wikidata_tag", score: o.score });
  }
  if (!files.size && !categories.length && !qids.size) {
    return { source: "wikimedia_commons", status: "not_applicable", note: "no OSM image / commons / wikidata tag and no Wikidata item on the approved pin", drafts: [], refused: [] };
  }
  const refused: Refusal[] = [];
  for (const [qid, m] of qids) {
    const url = wikidataItemUrl(qid);
    const pg = await page(env, url);
    if (!pg.ok) {
      refused.push({ projectId: p.id, source: "wikimedia_commons", imageUrl: null, pageUrl: url, reason: `Wikidata item not fetched: ${pg.reason}`, matchBasis: m.basis, matchRef: url });
      continue;
    }
    for (const f of parseWikidataP18(pg.html)) if (!files.has(f)) files.set(f, { basis: `wikidata_p18 (${m.basis})`, ref: url, score: m.score });
  }
  for (const c of categories.slice(0, 2)) {
    const url = commonsCategoryUrl(c.name);
    const pg = await page(env, url);
    if (!pg.ok) continue;
    for (const f of parseCategoryFiles(pg.html, 4)) if (!files.has(f)) files.set(f, { basis: c.basis, ref: `${c.ref} → ${url}`, score: Math.min(c.score, 0.6) });
  }
  const drafts: Draft[] = [];
  for (const [name, m] of files) {
    if (drafts.length >= env.maxPerProject) break;
    const filePage = commonsFilePageUrl(name);
    const pg = await page(env, filePage);
    const base = { projectId: p.id, source: "wikimedia_commons" as const, matchBasis: m.basis, matchRef: m.ref, pageUrl: filePage };
    if (!pg.ok) {
      refused.push({ ...base, imageUrl: null, reason: `Commons file page not fetched: ${pg.reason}` });
      continue;
    }
    const info = parseCommonsFilePage(pg.html);
    // A multi-licensed file is usable under any one of its licences: take the first acceptable one.
    const verdicts = (info.licences.length ? info.licences : [{ short: info.licenceShort, url: info.licenceUrl }]).map((l) => classifyLicence(l.short, l.url));
    const lic = verdicts.find((v) => v.ok) ?? verdicts[0];
    if (!lic.ok) {
      refused.push({ ...base, imageUrl: info.originalUrl, reason: `licence refused: ${lic.reason}` });
      continue;
    }
    drafts.push({
      ...base, imageUrl: commonsThumbUrl(name, info.width) ?? info.originalUrl ?? "", fallbackUrls: info.originalUrl ? [info.originalUrl] : [],
      title: name.replace(/_/g, " "), matchConfidence: Math.round(m.score * 100) / 100, assetType: "site_photo",
      licence: lic.short, licenceUrl: lic.url, author: info.author,
      attribution: attributionLine({ author: info.author, licence: lic.short, via: "Wikimedia Commons" }), rightsHolder: (info.author ?? "Wikimedia Commons contributor").slice(0, 300),
      sourceName: `Wikimedia Commons: File:${name}`.slice(0, 200), proposedRights: lic.rights, publishDirect: false, developerId: null,
    });
  }
  return outcome("wikimedia_commons", drafts, refused, "linked Wikidata item / OSM element has no Commons image");
}

/* ---------- 5. Openverse (CC search) and 6. Mapillary: robots.txt checked first on every run ---------- */

export async function openverse(p: ProjectCtx, env: SourceEnv): Promise<SourceOutcome> {
  const url = `https://api.openverse.org/v1/images/?q=${encodeURIComponent(p.name)}&license_type=commercial,modification&page_size=5`;
  const r = await env.client.getJson(url);
  if (!r.ok) {
    return {
      source: "openverse", status: "skipped", note: r.reason, drafts: [],
      refused: [{ projectId: p.id, source: "openverse", imageUrl: null, pageUrl: url, reason: r.reason, matchBasis: "name_search", matchRef: null }],
    };
  }
  // Reached only if Openverse ever allows its API path in robots.txt. A name search is NOT a reliable match for a
  // specific building, so results are queued with low confidence for an editor to judge.
  const drafts: Draft[] = [];
  const results = ((r.json as { results?: unknown[] }).results ?? []) as Record<string, unknown>[];
  for (const x of results.slice(0, Math.min(3, env.maxPerProject))) {
    const lic = classifyLicence(`CC ${String(x.license ?? "").toUpperCase()} ${String(x.license_version ?? "")}`.trim(), String(x.license_url ?? ""));
    if (!lic.ok || !x.url) continue;
    drafts.push({
      projectId: p.id, source: "openverse", matchBasis: "name_search", matchRef: url, matchConfidence: 0.2, imageUrl: String(x.url), pageUrl: String(x.foreign_landing_url ?? ""),
      title: String(x.title ?? "").slice(0, 300) || null, assetType: "site_photo", licence: lic.short, licenceUrl: lic.url, author: String(x.creator ?? "") || null,
      attribution: attributionLine({ author: String(x.creator ?? ""), licence: lic.short, via: `Openverse (${String(x.source ?? "")})` }),
      rightsHolder: String(x.creator ?? "Openverse contributor").slice(0, 300), sourceName: `Openverse: ${String(x.source ?? "")}`.slice(0, 200),
      proposedRights: lic.rights, publishDirect: false, developerId: null,
    });
  }
  return outcome("openverse", drafts, [], "no CC result for the project name");
}

export async function mapillary(p: ProjectCtx, env: SourceEnv): Promise<SourceOutcome> {
  if (!env.mapillaryToken) return { source: "mapillary", status: "skipped", note: "MAPILLARY_TOKEN not set (optional source)", drafts: [], refused: [] };
  if (p.lat == null || p.lng == null || p.locationStatus === "pending") return { source: "mapillary", status: "not_applicable", note: "no published pin", drafts: [], refused: [] };
  const d = 0.0006; // ≈ 60 m box around the pin
  const bbox = [p.lng - d, p.lat - d, p.lng + d, p.lat + d].map((v) => v.toFixed(6)).join(",");
  const url = `https://graph.mapillary.com/images?fields=id,thumb_1024_url,captured_at,creator&bbox=${bbox}&limit=3`;
  const r = await env.client.getJson(url, { Authorization: `OAuth ${env.mapillaryToken}` });
  if (!r.ok) {
    return {
      source: "mapillary", status: "skipped", note: r.reason, drafts: [],
      refused: [{ projectId: p.id, source: "mapillary", imageUrl: null, pageUrl: "https://graph.mapillary.com/images", reason: r.reason, matchBasis: "near_pin", matchRef: null }],
    };
  }
  const drafts: Draft[] = [];
  for (const x of (((r.json as { data?: unknown[] }).data ?? []) as Record<string, unknown>[]).slice(0, 2)) {
    const creator = String((x.creator as { username?: string } | undefined)?.username ?? "Mapillary contributor");
    if (!x.thumb_1024_url) continue;
    drafts.push({
      projectId: p.id, source: "mapillary", matchBasis: "street_level_near_pin", matchRef: `${p.lat},${p.lng}`, matchConfidence: 0.3,
      imageUrl: String(x.thumb_1024_url), pageUrl: `https://www.mapillary.com/app/?pKey=${String(x.id)}`, title: `Mapillary image ${String(x.id)}`, assetType: "site_photo",
      licence: "CC BY-SA 4.0", licenceUrl: "https://creativecommons.org/licenses/by-sa/4.0/", author: creator,
      attribution: attributionLine({ author: creator, licence: "CC BY-SA 4.0", via: "Mapillary" }), rightsHolder: creator, sourceName: "Mapillary",
      proposedRights: "cc_licence", publishDirect: false, developerId: null,
    });
  }
  return outcome("mapillary", drafts, [], "no street-level image within ~60 m");
}
