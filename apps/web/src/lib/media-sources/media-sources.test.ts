import { deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { wikimediaUserAgent } from "./client";
import {
  commonsCategoryName, commonsFileName, commonsThumbUrl, commonsUploadUrl, parseCategoryFiles, parseCommonsFilePage, parseWikidataP18, qidsIn,
} from "./commons";
import { extractShareImages, extractYoutubeIds, isLikelySiteWideImage, unwrapNextImage, youtubeIdFromThumb, youtubeThumbUrls } from "./discover";
import { attributionLine, classifyLicence } from "./licence";
import { parseOsmRef, pickImageTags } from "./osm-tags";
import { extractPdfImages } from "./pdf";

describe("licence", () => {
  it("accepts CC0, public domain, CC BY and CC BY-SA", () => {
    expect(classifyLicence("CC0", null)).toMatchObject({ ok: true, rights: "public_domain", attributionRequired: false });
    expect(classifyLicence("Public domain", null)).toMatchObject({ ok: true, rights: "public_domain" });
    expect(classifyLicence("CC BY 4.0", "https://creativecommons.org/licenses/by/4.0")).toMatchObject({ ok: true, rights: "cc_licence", attributionRequired: true });
    expect(classifyLicence("CC BY-SA 3.0", null)).toMatchObject({ ok: true, rights: "cc_licence" });
    expect(classifyLicence(null, "https://creativecommons.org/licenses/by-sa/4.0")).toMatchObject({ ok: true, rights: "cc_licence" });
  });
  it("refuses NC, ND, GFDL-only, fair use and unknown", () => {
    expect(classifyLicence("CC BY-NC-SA 4.0", null).ok).toBe(false);
    expect(classifyLicence("CC BY-ND 2.0", null).ok).toBe(false);
    expect(classifyLicence("GFDL", null).ok).toBe(false);
    expect(classifyLicence("Fair use", null).ok).toBe(false);
    expect(classifyLicence("", null).ok).toBe(false);
    expect(classifyLicence("Some custom licence", null).ok).toBe(false);
  });
  it("builds an attribution line", () => {
    expect(attributionLine({ author: "Jane Doe", licence: "CC BY-SA 4.0", via: "Wikimedia Commons" })).toBe("Jane Doe · CC BY-SA 4.0 · via Wikimedia Commons");
    expect(attributionLine({ author: null, licence: "CC0", via: "X" })).toContain("Unknown author");
  });
});

describe("commons", () => {
  it("normalises file and category references", () => {
    expect(commonsFileName("File:Palais Royale 1.jpg")).toBe("Palais_Royale_1.jpg");
    expect(commonsFileName("https://commons.wikimedia.org/wiki/File:Metro_House_Colaba.jpg")).toBe("Metro_House_Colaba.jpg");
    expect(commonsFileName("Category:Antilia")).toBeNull();
    expect(commonsFileName("https://example.com/a.jpg")).toBeNull();
    expect(commonsCategoryName("Category:Bombay House")).toBe("Bombay_House");
    expect(qidsIn('{"ref":"https://www.wikidata.org/wiki/Q117032066"} Q5;Q42')).toEqual(["Q117032066", "Q5", "Q42"]);
  });
  it("computes the MediaWiki hashed upload and thumb paths", () => {
    // md5("Palais_Royale_1.jpg") starts with "bb" (verified against the Commons file page).
    expect(commonsUploadUrl("Palais_Royale_1.jpg")).toBe("https://upload.wikimedia.org/wikipedia/commons/b/bb/Palais_Royale_1.jpg");
    expect(commonsThumbUrl("Palais_Royale_1.jpg", 4000)).toBe("https://upload.wikimedia.org/wikipedia/commons/thumb/b/bb/Palais_Royale_1.jpg/1280px-Palais_Royale_1.jpg");
    expect(commonsThumbUrl("Palais_Royale_1.jpg", 800)).toBeNull();
  });
  it("reads P18 from a Wikidata item page (data-property-id repeats the id)", () => {
    const html = `<div class="wikibase-statementgroupview" id="P31" data-property-id="P31"><a href="https://commons.wikimedia.org/wiki/File:Not_this.jpg">x</a></div>
      <div class="wikibase-statementgroupview" id="P18" data-property-id="P18">
        <a href="/wiki/Property:P18">image</a>
        <a href="https://commons.wikimedia.org/wiki/File:Palais_Royale_1.jpg">Palais Royale 1.jpg</a>
      </div><div class="wikibase-statementgroupview" id="P17" data-property-id="P17"><a href="https://commons.wikimedia.org/wiki/File:Flag.svg">f</a></div>`;
    expect(parseWikidataP18(html)).toEqual(["Palais_Royale_1.jpg"]);
    expect(parseWikidataP18("<div>no image</div>")).toEqual([]);
  });
  it("reads the licence block, author and original URL from a Commons file page", () => {
    const html = `<a href="https://upload.wikimedia.org/wikipedia/commons/9/96/Devidas_Mansion.jpg?utm_source=x">Original file</a> (6,000 × 4,000 pixels, file size: 9 MB)
      <td id="fileinfotpl&#95;aut" class="fileinfo-paramfield" lang="en">Author</td>
      <td><a href="/wiki/User:T">Timothy A. Gonsalves</a></td>
      <span class="licensetpl&#95;link" style="display:none;">https://creativecommons.org/licenses/by-sa/4.0</span>
      <span class="licensetpl&#95;short" style="display:none;">CC BY-SA 4.0 </span>
      <span class="licensetpl&#95;attr&#95;req" style="display:none;">true</span>`;
    const info = parseCommonsFilePage(html);
    expect(info).toMatchObject({
      licenceShort: "CC BY-SA 4.0", licenceUrl: "https://creativecommons.org/licenses/by-sa/4.0", author: "Timothy A. Gonsalves",
      originalUrl: "https://upload.wikimedia.org/wikipedia/commons/9/96/Devidas_Mansion.jpg", width: 6000, height: 4000, attributionRequired: true,
    });
  });
  it("reads a licensetpl_attr div without swallowing the licence text", () => {
    const html = `<span class="licensetpl&#95;short">CC BY-SA 3.0</span><div class="licensetpl&#95;attr">Tejas Itraj (on Panoramio)</div></div>
      <div class="rlicense-desc">You are free: to share – to copy, distribute and transmit the work</div>`;
    expect(parseCommonsFilePage(html)).toMatchObject({ author: "Tejas Itraj (on Panoramio)", licenceShort: "CC BY-SA 3.0" });
  });
  it("lists every licence block of a multi-licensed file", () => {
    const html = `<table class="licensetpl&#95;wrapper"><span class="licensetpl&#95;short">GFDL</span></table>
      <table class="licensetpl&#95;wrapper"><span class="licensetpl&#95;link">https://creativecommons.org/licenses/by-sa/3.0</span><span class="licensetpl&#95;short">CC BY-SA 3.0</span></table>`;
    const info = parseCommonsFilePage(html);
    expect(info.licences).toEqual([{ short: "GFDL", url: null }, { short: "CC BY-SA 3.0", url: "https://creativecommons.org/licenses/by-sa/3.0" }]);
    expect(info.licences.map((l) => classifyLicence(l.short, l.url)).find((v) => v.ok)).toMatchObject({ rights: "cc_licence", short: "CC BY-SA 3.0" });
  });
  it("lists gallery files of a category page, not sub-categories", () => {
    const html = `<div id="mw-subcategories"><a href="/wiki/Category:Sub">Sub</a></div><div id="mw-category-media">
      <a href="/wiki/File:A_1.jpg" class="mw-file-description"></a><a href="/wiki/File:A_1.jpg">A 1</a><a href="/wiki/File:Plan.pdf"></a><a href="/wiki/File:B.png"></a></div>`;
    expect(parseCategoryFiles(html)).toEqual(["A_1.jpg", "B.png"]);
  });
});

describe("discover", () => {
  const page = "https://www.example-dev.com/projects/tower-a";
  it("finds og:image / twitter:image", () => {
    const html = `<head><meta property="og:image" content="/img/hero.jpg"><meta name="twitter:image" content="https://cdn.example-dev.com/hero.jpg"><meta property="og:image" content="/img/hero.jpg"></head>`;
    expect(extractShareImages(html, page)).toEqual(["https://www.example-dev.com/img/hero.jpg", "https://cdn.example-dev.com/hero.jpg"]);
  });
  it("finds embedded YouTube ids", () => {
    const html = `<iframe src="https://www.youtube.com/embed/xF1DEIuZGEY?rel=0"></iframe><a href="https://youtu.be/abcdefghijk">v</a>
      <lite-youtube videoid="ZZZZZZZZZZZ"></lite-youtube><a href="https://www.youtube.com/watch?v=xF1DEIuZGEY">again</a><a href="/contact">c</a>`;
    expect(extractYoutubeIds(html, page)).toEqual(["xF1DEIuZGEY", "abcdefghijk", "ZZZZZZZZZZZ"]);
    expect(youtubeThumbUrls("xF1DEIuZGEY")[0]).toBe("https://i.ytimg.com/vi/xF1DEIuZGEY/maxresdefault.jpg");
    expect(youtubeIdFromThumb("https://i.ytimg.com/vi/xF1DEIuZGEY/maxresdefault.jpg")).toBe("xF1DEIuZGEY");
    expect(youtubeIdFromThumb("https://example.com/vi/xF1DEIuZGEY/a.jpg")).toBeNull();
  });
  it("unwraps Next.js optimizer URLs and flags site-wide share images", () => {
    expect(unwrapNextImage("https://www.r.com/_next/image?url=https%3A%2F%2Fapi.r.com%2Fuploads%2Fa.jpg&w=1920&q=75", page)).toBe("https://api.r.com/uploads/a.jpg");
    expect(unwrapNextImage("https://www.r.com/_next/image?url=%2Fuploads%2Fb.jpg&w=640", "https://www.r.com/p")).toBe("https://www.r.com/uploads/b.jpg");
    expect(unwrapNextImage("https://www.r.com/uploads/a.jpg", page)).toBeNull();
    expect(isLikelySiteWideImage("https://x.com/assets/og-image.jpg")).toBe(true);
    expect(isLikelySiteWideImage("https://x.com/assets/logo.png")).toBe(true);
    expect(isLikelySiteWideImage("https://x.com/uploads/tower-a-elevation.jpg")).toBe(false);
  });
});

describe("osm tags", () => {
  it("parses location_candidates.source_ref and keeps image-bearing tags only", () => {
    expect(parseOsmRef("https://www.openstreetmap.org/way/915562621")).toEqual({ type: "way", id: 915562621 });
    expect(parseOsmRef("https://www.wikidata.org/wiki/Q1")).toBeNull();
    expect(pickImageTags({ name: "X", building: "yes" })).toBeNull();
    expect(pickImageTags({ name: "X", wikidata: "Q1", highway: "x" })).toEqual({ name: "X", wikidata: "Q1" });
  });
});

describe("wikimedia user agent", () => {
  it("adds a public contact URL, never accepts localhost or an e-mail", () => {
    expect(wikimediaUserAgent("https://www.example.org")).toBe("MMR-Property-Map/0.1 (open-data research; +https://www.example.org)");
    expect(wikimediaUserAgent("http://localhost:3000")).toBeNull();
    expect(wikimediaUserAgent("someone@example.org")).toBeNull();
    expect(wikimediaUserAgent("")).toBeNull();
  });
});

/** A minimal one-page PDF with one RGB image XObject (FlateDecode), offsets computed for a valid xref table. */
function pdfWithImage(w: number, h: number): Buffer {
  const pixels = Buffer.alloc(w * h * 3);
  for (let i = 0; i < w * h; i++) pixels.set([(i % w) & 255, 120, 200], i * 3);
  const img = deflateSync(pixels);
  const content = Buffer.from(`q ${w} 0 0 ${h} 0 0 cm /Im1 Do Q`);
  const objs: Buffer[] = [
    Buffer.from("<< /Type /Catalog /Pages 2 0 R >>"),
    Buffer.from("<< /Type /Pages /Kids [3 0 R] /Count 1 >>"),
    Buffer.from(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Resources << /XObject << /Im1 4 0 R >> >> /Contents 5 0 R >>`),
    Buffer.concat([Buffer.from(`<< /Type /XObject /Subtype /Image /Width ${w} /Height ${h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length ${img.length} >>\nstream\n`), img, Buffer.from("\nendstream")]),
    Buffer.concat([Buffer.from(`<< /Length ${content.length} >>\nstream\n`), content, Buffer.from("\nendstream")]),
  ];
  const parts: Buffer[] = [Buffer.from("%PDF-1.4\n")];
  const offsets: number[] = [];
  let pos = parts[0].length;
  objs.forEach((o, i) => {
    const chunk = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`), o, Buffer.from("\nendobj\n")]);
    offsets.push(pos);
    parts.push(chunk);
    pos += chunk.length;
  });
  const xref = `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  parts.push(Buffer.from(`${xref}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${pos}\n%%EOF\n`));
  return Buffer.concat(parts);
}

describe("brochure PDF images", () => {
  it("extracts a large embedded image as JPEG and drops small ones", async () => {
    const big = await extractPdfImages(pdfWithImage(800, 600));
    expect(big).toHaveLength(1);
    expect(big[0]).toMatchObject({ page: 1, width: 800, height: 600 });
    expect(big[0].body.subarray(0, 3).toString("hex")).toBe("ffd8ff");
    expect(await extractPdfImages(pdfWithImage(200, 150))).toHaveLength(0);
  });
});
