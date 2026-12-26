/**
 * Image type detection and decoding for downloaded assets (pure; sharp only).
 *
 *  - PNG / JPEG / WebP are stored byte-for-byte as downloaded (never edited: watermarks are never removed).
 *  - SVG (logos) and GIF are rasterised to PNG for storage: an SVG served from our storage could carry script,
 *    so we never store SVG markup. SVGs with script, external references or entities are refused outright.
 *  - Anything else (ICO, AVIF, HTML error pages…) is refused.
 */
import sharp from "sharp";
import { sniffType } from "../media";

export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_INPUT_PIXELS = 60_000_000;

export type SourceFormat = "png" | "jpeg" | "webp" | "svg" | "gif";

export type DecodedImage = {
  sourceFormat: SourceFormat;
  /** Bytes to store (original for PNG/JPEG/WebP, PNG rendition for SVG/GIF). */
  body: Buffer;
  mime: "image/png" | "image/jpeg" | "image/webp";
  ext: "png" | "jpg" | "webp";
  width: number;
  height: number;
  hasAlpha: boolean;
};

function looksLikeSvg(buf: Buffer): boolean {
  const head = buf.subarray(0, 2048).toString("utf8").replace(/^﻿/, "").trimStart().toLowerCase();
  return head.startsWith("<svg") || ((head.startsWith("<?xml") || head.startsWith("<!--")) && head.includes("<svg"));
}

/** SVG features we refuse to render (script, foreign content, external/linked resources, entity expansion). */
export function unsafeSvgReason(svg: string): string | null {
  const s = svg.toLowerCase();
  if (s.includes("<!entity") || s.includes("<!doctype")) return "SVG declares a DOCTYPE/entities";
  if (s.includes("<script")) return "SVG contains script";
  if (s.includes("<foreignobject")) return "SVG contains foreignObject";
  if (/\bon[a-z]+\s*=/.test(s)) return "SVG contains event handlers";
  if (/(?:xlink:)?href\s*=\s*["']\s*(?!#|data:image\/)/.test(s)) return "SVG references an external resource";
  if (/url\(\s*["']?\s*(?!#)/.test(s)) return "SVG references an external resource";
  return null;
}

export function detectFormat(buf: Buffer): SourceFormat | null {
  const t = sniffType(buf);
  if (t?.mime === "image/png") return "png";
  if (t?.mime === "image/jpeg") return "jpeg";
  if (t?.mime === "image/webp") return "webp";
  if (buf.length >= 6 && buf.subarray(0, 4).toString("latin1") === "GIF8") return "gif";
  if (looksLikeSvg(buf)) return "svg";
  return null;
}

export async function decodeImage(buf: Buffer, opts: { svgWidth?: number } = {}): Promise<{ ok: true; image: DecodedImage } | { ok: false; reason: string }> {
  if (buf.length === 0) return { ok: false, reason: "empty response" };
  if (buf.length > MAX_IMAGE_BYTES) return { ok: false, reason: `larger than ${MAX_IMAGE_BYTES / 1024 / 1024} MB` };
  const format = detectFormat(buf);
  if (!format) return { ok: false, reason: "not a PNG, JPEG, WebP, GIF or SVG image" };
  try {
    if (format === "svg") {
      const bad = unsafeSvgReason(buf.toString("utf8"));
      if (bad) return { ok: false, reason: bad };
      const width = opts.svgWidth ?? 600;
      const { data, info } = await sharp(buf, { density: 300, limitInputPixels: MAX_INPUT_PIXELS })
        .resize({ width, height: width, fit: "inside" })
        .png()
        .toBuffer({ resolveWithObject: true });
      return { ok: true, image: { sourceFormat: "svg", body: data, mime: "image/png", ext: "png", width: info.width, height: info.height, hasAlpha: true } };
    }
    if (format === "gif") {
      const { data, info } = await sharp(buf, { pages: 1, limitInputPixels: MAX_INPUT_PIXELS }).png().toBuffer({ resolveWithObject: true });
      return { ok: true, image: { sourceFormat: "gif", body: data, mime: "image/png", ext: "png", width: info.width, height: info.height, hasAlpha: info.channels === 4 } };
    }
    const meta = await sharp(buf, { limitInputPixels: MAX_INPUT_PIXELS }).metadata();
    if (!meta.width || !meta.height) return { ok: false, reason: "could not read image dimensions" };
    const mime = format === "png" ? "image/png" : format === "jpeg" ? "image/jpeg" : "image/webp";
    const ext = format === "png" ? "png" : format === "jpeg" ? "jpg" : "webp";
    return { ok: true, image: { sourceFormat: format, body: buf, mime, ext, width: meta.width, height: meta.height, hasAlpha: !!meta.hasAlpha } };
  } catch (e) {
    return { ok: false, reason: `could not decode image (${e instanceof Error ? e.message : String(e)})` };
  }
}
