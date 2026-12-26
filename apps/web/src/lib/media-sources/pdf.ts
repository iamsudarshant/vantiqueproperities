/**
 * Embedded images of a brochure PDF, with tools already installed: unpdf (pdf.js) decodes each page's image
 * XObjects to raw pixels, sharp encodes them to JPEG. No rasterising of whole pages (that would capture text,
 * prices and disclaimers), no OCR. Small images (icons, logos) are dropped here; the caller applies the normal
 * size / duplicate checks afterwards.
 */
import sharp from "sharp";

export type PdfImage = { page: number; index: number; width: number; height: number; body: Buffer };

export const PDF_MIN_SIDE_PX = 600;

export async function extractPdfImages(
  pdf: Uint8Array,
  opts: { maxPages?: number; maxImages?: number; minSide?: number } = {},
): Promise<PdfImage[]> {
  const { extractImages, getDocumentProxy } = await import("unpdf");
  const doc = await getDocumentProxy(new Uint8Array(pdf));
  const maxPages = Math.min(doc.numPages, opts.maxPages ?? 40);
  const maxImages = opts.maxImages ?? 12;
  const minSide = opts.minSide ?? PDF_MIN_SIDE_PX;
  const out: PdfImage[] = [];
  for (let page = 1; page <= maxPages && out.length < maxImages; page++) {
    let imgs: Awaited<ReturnType<typeof extractImages>> = [];
    try {
      imgs = await extractImages(doc, page);
    } catch {
      continue; // an undecodable image stream on one page does not stop the rest
    }
    let index = 0;
    for (const im of imgs) {
      index++;
      if (Math.max(im.width, im.height) < minSide) continue;
      const body = await sharp(Buffer.from(im.data.buffer, im.data.byteOffset, im.data.byteLength), {
        raw: { width: im.width, height: im.height, channels: im.channels },
      })
        .flatten({ background: "#ffffff" })
        .jpeg({ quality: 88 })
        .toBuffer();
      out.push({ page, index, width: im.width, height: im.height, body });
      if (out.length >= maxImages) break;
    }
  }
  return out;
}
