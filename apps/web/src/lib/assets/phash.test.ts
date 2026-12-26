import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { dhash, findNearDuplicate, hamming, isNearDuplicate, PHASH_DUP_THRESHOLD } from "./phash";

/** A synthetic "picture": horizontal gradient plus a dark block, as PNG. */
async function picture(opts: { width?: number; height?: number; block?: [number, number, number, number]; invert?: boolean } = {}) {
  const w = opts.width ?? 320;
  const h = opts.height ?? 240;
  const raw = Buffer.alloc(w * h * 3);
  const [bx, by, bw, bh] = opts.block ?? [Math.round(w * 0.2), Math.round(h * 0.3), Math.round(w * 0.3), Math.round(h * 0.4)];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let v = Math.round((x / (w - 1)) * 200) + 20;
      if (x >= bx && x < bx + bw && y >= by && y < by + bh) v = 10;
      if (opts.invert) v = 255 - v;
      const i = (y * w + x) * 3;
      raw[i] = v;
      raw[i + 1] = Math.min(255, v + 10);
      raw[i + 2] = Math.max(0, v - 10);
    }
  }
  return sharp(raw, { raw: { width: w, height: h, channels: 3 } }).png().toBuffer();
}

describe("dhash", () => {
  it("is a 16-hex-char string and deterministic", async () => {
    const img = await picture();
    const a = await dhash(img);
    expect(a).toMatch(/^[0-9a-f]{16}$/);
    expect(await dhash(img)).toBe(a);
  });

  it("survives resizing and JPEG re-encoding", async () => {
    const png = await picture();
    const base = await dhash(png);
    const small = await sharp(png).resize(160, 120).png().toBuffer();
    const jpeg = await sharp(png).jpeg({ quality: 55 }).toBuffer();
    const webpBig = await sharp(png).resize(1280, 960).webp({ quality: 70 }).toBuffer();
    for (const v of [small, jpeg, webpBig]) expect(hamming(base, await dhash(v))).toBeLessThanOrEqual(PHASH_DUP_THRESHOLD);
  });

  it("separates different pictures", async () => {
    const a = await dhash(await picture());
    const b = await dhash(await picture({ invert: true }));
    const c = await dhash(await picture({ block: [200, 10, 100, 60] }));
    expect(hamming(a, b)).toBeGreaterThan(PHASH_DUP_THRESHOLD * 3);
    expect(hamming(a, c)).toBeGreaterThan(PHASH_DUP_THRESHOLD);
  });

  it("flattens transparency onto white (transparent logo == same logo on white)", async () => {
    const shape = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="300" height="100"><rect x="20" y="20" width="120" height="60" fill="#0e7c86"/><circle cx="220" cy="50" r="35" fill="#0f1e3d"/></svg>`);
    const transparent = await sharp(shape).png().toBuffer();
    const onWhite = await sharp(shape).flatten({ background: "#ffffff" }).jpeg().toBuffer();
    expect(hamming(await dhash(transparent), await dhash(onWhite))).toBeLessThanOrEqual(PHASH_DUP_THRESHOLD);
  });

  it("works with sharp-created solid images", async () => {
    const solid = await sharp({ create: { width: 400, height: 300, channels: 3, background: { r: 120, g: 130, b: 140 } } }).png().toBuffer();
    expect(await dhash(solid)).toBe("0000000000000000");
  });
});

describe("hamming / dedupe", () => {
  it("counts differing bits", () => {
    expect(hamming("0000000000000000", "0000000000000000")).toBe(0);
    expect(hamming("0000000000000000", "ffffffffffffffff")).toBe(64);
    expect(hamming("0000000000000001", "0000000000000003")).toBe(1);
    expect(() => hamming("xyz", "0000000000000000")).toThrow();
  });

  it("uses the threshold", () => {
    expect(isNearDuplicate("0000000000000000", "000000000000003f")).toBe(true); // 6 bits
    expect(isNearDuplicate("0000000000000000", "000000000000007f")).toBe(false); // 7 bits
  });

  it("finds the closest existing item and ignores invalid hashes", () => {
    const found = findNearDuplicate("0000000000000000", [
      { id: 1, phash: "00000000000000ff" },
      { id: 2, phash: "0000000000000003" },
      { id: 3, phash: null },
      { id: 4, phash: "bad" },
    ]);
    expect(found?.id).toBe(2);
    expect(found?.distance).toBe(2);
    expect(findNearDuplicate("ffffffffffffffff", [{ id: 1, phash: "0000000000000000" }])).toBeNull();
  });
});
