/**
 * Optimised image URLs (perf 2026-12-27): local raster uploads go through Next's image optimiser, which serves
 * AVIF or WebP at the requested width and caches the result (next.config images). SVGs, S3 URLs and anything that
 * is not under /uploads/ are returned unchanged. Widths must be in next.config images.deviceSizes / imageSizes.
 */
const OPTIMISABLE = /^\/uploads\/[^?#]+\.(jpe?g|png|webp|gif)$/i;

export function optimizedSrc(url: string, width: number): string {
  if (!OPTIMISABLE.test(url)) return url;
  return `/_next/image?url=${encodeURIComponent(url)}&w=${width}&q=75`;
}

/** srcset for a responsive image ("…640w, …1080w"), or undefined when the URL cannot be optimised. */
export function optimizedSrcSet(url: string, widths: readonly number[]): string | undefined {
  if (!OPTIMISABLE.test(url)) return undefined;
  return widths.map((w) => `${optimizedSrc(url, w)} ${w}w`).join(", ");
}
