import "server-only";
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { RowDataPacket } from "@/lib/pg-compat";
import sharp from "sharp";
import { pool } from "../db";
import { classify } from "./classify";
import { reclassify } from "./inventory";
import { storeExtraction } from "./import";
import { parseMahaReraOcr, type OcrWord } from "./ocr-parse";
import { resolveProjectFile } from "./paths";
import type { Payload } from "./extract";

/**
 * Rescan engines (stage 2/3):
 *  - tesseract (default, offline after the first language-data download): sharp tiles (1100 px, 120 px overlap) →
 *    tesseract.js words with boxes → ocr-parse label/value proximity → SCHEMA payload with low-confidence fields null
 *    and listed as unreadable (manual_review);
 *  - claude-vision: only when ANTHROPIC_API_KEY is set; image blocks per tile → SCHEMA JSON (model claude-opus-5-5),
 *    stored as its own extraction and compared with the tesseract run; without a key it records status 'skipped';
 *  - documents: PDF text via unpdf (scanned pages → TODO OCR via pdf rasterisation), DOCX / XLSX → TODO (would need
 *    mammoth / a sheet reader, not installed).
 * Every run is append-only and idempotent (file × engine × version × payload hash).
 */

export const TILE_H = 1100;
export const OVERLAP = 120;
const SCALE = 2;
export const TESSERACT_ENGINE_VERSION = "tesseract.js-7/parser-1";
export const VISION_ENGINE_VERSION = "claude-opus-5-5/vision-1";
export const VISION_MODEL = "claude-opus-5-5";

export type Tile = { index: number; top: number; height: number; png: Buffer };

export async function tileImage(buf: Buffer): Promise<{ width: number; height: number; tiles: Tile[] }> {
  const meta = await sharp(buf).metadata();
  const width = meta.width ?? 0, height = meta.height ?? 0;
  const tiles: Tile[] = [];
  for (let top = 0, i = 0; top < height; top += TILE_H - OVERLAP, i++) {
    const h = Math.min(TILE_H, height - top);
    tiles.push({ index: i, top, height: h, png: await sharp(buf).extract({ left: 0, top, width, height: h }).png().toBuffer() });
    if (top + h >= height) break;
  }
  return { width, height, tiles };
}

type TessWorker = { recognize: (img: Buffer, opts?: unknown, output?: unknown) => Promise<{ data: { text: string; blocks?: unknown[] | null } }>; terminate: () => Promise<unknown> };
let workerPromise: Promise<TessWorker> | null = null;

async function worker(): Promise<TessWorker> {
  if (!workerPromise) {
    workerPromise = (async () => {
      const { createWorker } = await import("tesseract.js");
      const cachePath = path.join(process.env.TEMP ?? process.env.TMPDIR ?? "/tmp", "vpapp-tesseract-cache");
      return (await createWorker("eng", 1, { cachePath })) as unknown as TessWorker;
    })();
  }
  return workerPromise;
}

export async function terminateOcr() {
  if (workerPromise) {
    const w = await workerPromise;
    workerPromise = null;
    await w.terminate();
  }
}

type Box = { x0: number; y0: number; x1: number; y1: number };
type TessBlock = { paragraphs?: { lines?: { words?: { text: string; confidence: number; bbox: Box }[] }[] }[] };

/** OCR every tile; words are returned in page coordinates, overlap duplicates removed. */
export async function ocrTiles(tiles: Tile[]): Promise<{ words: OcrWord[]; text: string }> {
  const w = await worker();
  const words: OcrWord[] = [];
  const texts: string[] = [];
  for (const t of tiles) {
    // 2x upscale + greyscale: the page text is small UI type; tesseract reads it markedly better enlarged.
    const img = await sharp(t.png).resize({ width: Math.round(((await sharp(t.png).metadata()).width ?? 1463) * SCALE) }).greyscale().png().toBuffer();
    const r = await w.recognize(img, {}, { blocks: true, text: true });
    texts.push(r.data.text);
    for (const b of (r.data.blocks ?? []) as TessBlock[]) {
      for (const p of b.paragraphs ?? []) for (const l of p.lines ?? []) for (const wd of l.words ?? []) {
        // Words fully inside the overlap band were already read from the previous tile.
        const b = { x0: wd.bbox.x0 / SCALE, x1: wd.bbox.x1 / SCALE, y0: wd.bbox.y0 / SCALE, y1: wd.bbox.y1 / SCALE };
        if (t.index > 0 && b.y1 <= OVERLAP) continue;
        words.push({ text: wd.text, conf: wd.confidence, x0: b.x0, x1: b.x1, y0: b.y0 + t.top, y1: b.y1 + t.top });
      }
    }
  }
  return { words, text: texts.join("\n\f\n") };
}

export type EngineResult = { fileId: number; engine: string; status: string; stored: boolean; found?: number; expected?: number; error?: string };

async function fileRow(fileId: number): Promise<RowDataPacket> {
  const [[f]] = await pool().query<RowDataPacket[]>("SELECT id, rel_path, kind, view_id FROM source_files WHERE id = ?", [fileId]);
  if (!f) throw new Error(`File ${fileId} not found.`);
  return f;
}

/** Tesseract rescan of one image file. */
export async function ocrFile(fileId: number): Promise<EngineResult> {
  const f = await fileRow(fileId);
  if (f.kind !== "image") return documentFile(fileId);
  try {
    const buf = await readFile(resolveProjectFile(f.rel_path));
    const { width, height, tiles } = await tileImage(buf);
    const { words, text } = await ocrTiles(tiles);
    const name = String(f.rel_path).split("/").pop()!;
    const parsed = parseMahaReraOcr(words, { file: name, viewId: f.view_id, width, height, tiles: tiles.length });
    const isPage = classify("image", text) === "maharera_project_page";
    const { id } = await storeExtraction({
      fileId, engine: "tesseract", engineVersion: TESSERACT_ENGINE_VERSION, payload: isPage ? (parsed.payload as Payload) : null, ocrText: text,
      status: isPage ? "partial" : "ok", sourceName: `tesseract ${tiles.length} tiles`,
    });
    await reclassify(fileId);
    await pool().query("UPDATE source_files SET processed_at = UTC_TIMESTAMP(), status = IF(status IN ('new','failed'), 'manual_review', status), error = NULL WHERE id = ?", [fileId]);
    return { fileId, engine: "tesseract", status: "ok", stored: !!id, found: parsed.found, expected: parsed.expected };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await pool().query("UPDATE source_files SET status = 'failed', error = ? WHERE id = ?", [msg.slice(0, 1000), fileId]);
    return { fileId, engine: "tesseract", status: "failed", stored: false, error: msg };
  }
}

/* ------------------------------------------------------------------ documents (small interfaces) */

export interface DocumentExtractor {
  readonly engine: "pdf-text" | "docx" | "xlsx";
  supports(ext: string): boolean;
  /** Returns the text and per-page text; null when the dependency is missing. */
  extract(buf: Buffer): Promise<{ text: string; pages: string[] } | null>;
}

export const pdfExtractor: DocumentExtractor = {
  engine: "pdf-text",
  supports: (ext) => ext === ".pdf",
  async extract(buf) {
    const { extractText, getDocumentProxy } = await import("unpdf");
    const pdf = await getDocumentProxy(new Uint8Array(buf));
    const { text } = await extractText(pdf, { mergePages: false });
    const pages = (Array.isArray(text) ? text : [text]).map(String);
    // TODO: pages with no text layer → rasterise and OCR (needs a PDF renderer; not installed).
    return { text: pages.map((p, i) => `--- page ${i + 1} ---\n${p}`).join("\n"), pages };
  },
};

/** TODO: DOCX via mammoth and XLSX via a sheet reader - not installed; these report 'skipped'. */
export const docxExtractor: DocumentExtractor = { engine: "docx", supports: (ext) => ext === ".docx", extract: async () => null };
export const xlsxExtractor: DocumentExtractor = { engine: "xlsx", supports: (ext) => ext === ".xlsx" || ext === ".csv", extract: async () => null };
export const DOCUMENT_EXTRACTORS = [pdfExtractor, docxExtractor, xlsxExtractor];

export async function documentFile(fileId: number): Promise<EngineResult> {
  const [[f]] = await pool().query<RowDataPacket[]>("SELECT id, rel_path, ext, kind FROM source_files WHERE id = ?", [fileId]);
  const ex = DOCUMENT_EXTRACTORS.find((x) => x.supports(String(f.ext)));
  if (!ex) return { fileId, engine: "none", status: "skipped", stored: false, error: `no extractor for ${f.ext}` };
  try {
    const r = await ex.extract(await readFile(resolveProjectFile(f.rel_path)));
    if (!r) {
      await storeExtraction({ fileId, engine: ex.engine, engineVersion: "todo", payload: null, status: "skipped", error: `${ex.engine} extractor not installed` });
      return { fileId, engine: ex.engine, status: "skipped", stored: false, error: "extractor not installed" };
    }
    const { id } = await storeExtraction({ fileId, engine: ex.engine, engineVersion: "unpdf-1", payload: null, ocrText: r.text, status: "ok", sourceName: `${r.pages.length} page(s)` });
    await reclassify(fileId);
    await pool().query("UPDATE source_files SET processed_at = UTC_TIMESTAMP(), status = IF(status IN ('new','failed'), 'processed', status) WHERE id = ?", [fileId]);
    return { fileId, engine: ex.engine, status: "ok", stored: !!id };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await pool().query("UPDATE source_files SET status = 'failed', error = ? WHERE id = ?", [msg.slice(0, 1000), fileId]);
    return { fileId, engine: ex.engine, status: "failed", stored: false, error: msg };
  }
}

/* ------------------------------------------------------------------ claude-vision */

export const VISION_PROMPT = `You are transcribing a full-page screenshot of a MahaRERA public project view, given as consecutive tiles (1100 px tall, 120 px overlap; do not double-count rows that appear in two tiles).
Return ONLY one JSON object following data/projects-extract/SCHEMA.md: sections basic, land, ccNa, address, promoter, directors, landowners, promoterDocuments, investorOtherThanPromoter, litigation, proformaAllotment, otherLegalDocuments, buildings, units, parking, phases, technicalDocuments, bank, financialEncumbrance, conveyance, complaints, appeals, unreadable, otherObservations; each section has "_tile".
Rules: copy values verbatim as displayed (no normalising, no unit conversion). Never guess: if a value is cut off, blurred or covered by the floating MahaRERA banner, set it to null and add {"field","tile","reason","candidate"} to "unreadable". Collapsed sections → "collapsed". "No Records Found" → []. Do not invent rows. Add any other labelled field to the closest section in camelCase. Do not transcribe bank account numbers.`;

/** Claude vision transcription of one image (only when ANTHROPIC_API_KEY is set). */
export async function visionFile(fileId: number): Promise<EngineResult> {
  const f = await fileRow(fileId);
  if (!process.env.ANTHROPIC_API_KEY) {
    return { fileId, engine: "claude-vision", status: "skipped", stored: false, error: "ANTHROPIC_API_KEY is not set; claude-vision engine is disabled (tesseract is the offline default)." };
  }
  if (f.kind !== "image") return { fileId, engine: "claude-vision", status: "skipped", stored: false, error: "not an image" };
  try {
    const { default: Anthropic } = await import("@anthropic-ai/sdk");
    const client = new Anthropic();
    const buf = await readFile(resolveProjectFile(f.rel_path));
    const { tiles } = await tileImage(buf);
    const content = [
      ...tiles.flatMap((t) => [
        { type: "text" as const, text: `Tile ${t.index} (page y ${t.top}–${t.top + t.height})` },
        { type: "image" as const, source: { type: "base64" as const, media_type: "image/png" as const, data: t.png.toString("base64") } },
      ]),
      { type: "text" as const, text: `File: ${String(f.rel_path).split("/").pop()}\n${VISION_PROMPT}` },
    ];
    const msg = await client.messages
      .stream({ model: VISION_MODEL, max_tokens: 64000, output_config: { effort: "high" }, messages: [{ role: "user", content }] })
      .finalMessage();
    if (msg.stop_reason === "refusal") throw new Error("model declined the request (refusal)");
    const text = msg.content.map((b) => (b.type === "text" ? b.text : "")).join("");
    const json = text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1);
    const payload = JSON.parse(json) as Payload;
    payload.file = String(f.rel_path).split("/").pop();
    payload.viewId = f.view_id;
    const { id } = await storeExtraction({ fileId, engine: "claude-vision", engineVersion: VISION_ENGINE_VERSION, payload, sourceName: `${VISION_MODEL} ${tiles.length} tiles` });
    return { fileId, engine: "claude-vision", status: "ok", stored: !!id };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { fileId, engine: "claude-vision", status: "failed", stored: false, error: msg };
  }
}

/** Files to (re)process for a mode. 'missing' = no extraction for the engine version; 'failed' = status failed. */
export async function filesFor(mode: "missing" | "failed" | "all", engine: "tesseract" | "claude-vision", ids: number[] = []): Promise<number[]> {
  if (ids.length) return ids;
  const version = engine === "tesseract" ? TESSERACT_ENGINE_VERSION : VISION_ENGINE_VERSION;
  const where = mode === "failed" ? "f.status = 'failed'"
    : mode === "missing" ? `NOT EXISTS (SELECT 1 FROM file_extractions e WHERE e.file_id = f.id AND e.engine = ? AND e.engine_version = ?)` : "1=1";
  const [rows] = await pool().query<RowDataPacket[]>(
    `SELECT f.id FROM source_files f WHERE f.status NOT IN ('missing','duplicate','skipped') AND f.kind IN ('image','pdf','document','spreadsheet') AND ${where} ORDER BY f.id`,
    mode === "missing" ? [engine, version] : [],
  );
  return rows.map((r) => Number(r.id));
}
