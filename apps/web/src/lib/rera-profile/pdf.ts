/**
 * PDF helpers for MahaRERA documents (Agent B). Text layer only: no OCR engine is installed, so scanned PDFs are
 * flagged `ocr_status = 'needed'` for manual reading / a future OCR step.
 */

/** PDF magic bytes: the file must start with "%PDF-" (never trust the browser MIME type or the extension). */
export function isPdf(buf: Uint8Array): boolean {
  return buf.length >= 5 && buf[0] === 0x25 && buf[1] === 0x50 && buf[2] === 0x44 && buf[3] === 0x46 && buf[4] === 0x2d;
}

/** Below this many non-whitespace characters per page on average, the PDF is treated as having no usable text layer. */
export const MIN_CHARS_PER_PAGE = 25;

export type PdfText = { pageCount: number; text: string; hasTextLayer: boolean };

export function hasTextLayer(text: string, pageCount: number): boolean {
  const chars = text.replace(/\s+/g, "").length;
  return pageCount > 0 && chars / pageCount >= MIN_CHARS_PER_PAGE;
}

/** Extract the text layer with unpdf (pdf.js). Pages are separated by a form feed. */
export async function extractPdfText(buf: Uint8Array): Promise<PdfText> {
  const { getDocumentProxy, extractText } = await import("unpdf");
  // pdf.js may transfer/detach the buffer it is given; pass a copy so the caller's Buffer stays usable.
  const pdf = await getDocumentProxy(new Uint8Array(buf));
  try {
    const { totalPages, text } = await extractText(pdf, { mergePages: false });
    const joined = text.map((t) => t.trim()).join("\n\f\n");
    return { pageCount: totalPages, text: joined, hasTextLayer: hasTextLayer(joined, totalPages) };
  } finally {
    await (pdf as unknown as { destroy?: () => Promise<void> }).destroy?.().catch(() => {});
  }
}
