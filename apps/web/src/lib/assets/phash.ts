/**
 * Perceptual hash (dHash, 64 bits → 16 hex chars) via sharp, and Hamming-distance de-duplication.
 *
 * dHash: flatten transparency onto white, convert to greyscale, resize to 9×8 (ignoring aspect ratio), then
 * for each row set bit i when pixel[i] is brighter than pixel[i+1]. Robust to re-encoding, resizing and small
 * colour changes; different pictures differ in roughly half of the 64 bits.
 */
import sharp from "sharp";

/** Two hashes at most this many bits apart are treated as the same picture (≈ 90 % similar). */
export const PHASH_DUP_THRESHOLD = 6;

const HEX = /^[0-9a-f]{16}$/;

export async function dhash(input: Buffer): Promise<string> {
  const { data, info } = await sharp(input, { failOn: "none", density: 72 })
    .flatten({ background: "#ffffff" })
    .greyscale()
    .resize(9, 8, { fit: "fill", kernel: "lanczos3" })
    .raw()
    .toBuffer({ resolveWithObject: true });
  if (info.width !== 9 || info.height !== 8) throw new Error("Unexpected resize result");
  const ch = info.channels;
  let hex = "";
  for (let y = 0; y < 8; y++) {
    // Two nibbles per row of 8 comparisons.
    for (let half = 0; half < 2; half++) {
      let nibble = 0;
      for (let k = 0; k < 4; k++) {
        const x = half * 4 + k;
        const left = data[(y * 9 + x) * ch];
        const right = data[(y * 9 + x + 1) * ch];
        nibble = (nibble << 1) | (left > right ? 1 : 0);
      }
      hex += nibble.toString(16);
    }
  }
  return hex;
}

export function isPhash(s: unknown): s is string {
  return typeof s === "string" && HEX.test(s);
}

/** Number of differing bits between two 16-hex-char hashes. */
export function hamming(a: string, b: string): number {
  if (!isPhash(a) || !isPhash(b)) throw new Error("Invalid perceptual hash");
  let n = 0;
  for (let i = 0; i < 16; i++) {
    let x = parseInt(a[i], 16) ^ parseInt(b[i], 16);
    while (x) {
      n += x & 1;
      x >>= 1;
    }
  }
  return n;
}

export function isNearDuplicate(a: string, b: string, threshold = PHASH_DUP_THRESHOLD): boolean {
  return hamming(a, b) <= threshold;
}

/** The closest existing item within the threshold, or null. */
export function findNearDuplicate<T extends { phash: string | null }>(hash: string, existing: T[], threshold = PHASH_DUP_THRESHOLD): (T & { distance: number }) | null {
  let best: (T & { distance: number }) | null = null;
  for (const e of existing) {
    if (!isPhash(e.phash)) continue;
    const d = hamming(hash, e.phash);
    if (d <= threshold && (!best || d < best.distance)) best = { ...e, distance: d };
  }
  return best;
}
