/**
 * Photo, video and document types for project media (owner request 2026-12-16). Pure.
 * The type is stored in project_media.role; media_assets.kind says what the file is (image, video, pdf…).
 */

export const PHOTO_ROLES = [
  { code: "gallery", label: "Photo", assetType: "site_photo" },
  { code: "elevation", label: "Building elevation", assetType: "elevation" },
  { code: "amenity", label: "Amenity", assetType: "amenity" },
  { code: "sample_flat", label: "Sample flat", assetType: "other" },
  { code: "progress", label: "Construction progress", assetType: "site_photo" },
  { code: "view", label: "View from the flat", assetType: "other" },
] as const;

export const VIDEO_ROLES = [
  { code: "video", label: "Video", assetType: null },
  { code: "walkthrough", label: "Site / flat walkthrough", assetType: null },
  { code: "progress_video", label: "Construction progress video", assetType: null },
] as const;

export const DOC_ROLES = [
  { code: "floor_plan", label: "Floor plan", assetType: "floor_plan" },
  { code: "unit_layout", label: "Flat layout / unit plan", assetType: "floor_plan" },
  { code: "master_plan", label: "Master plan / site layout", assetType: "layout_plan" },
  { code: "brochure", label: "Brochure", assetType: "brochure" },
  { code: "price_sheet", label: "Price sheet / cost sheet", assetType: "brochure" },
  { code: "payment_plan", label: "Payment plan", assetType: "brochure" },
  { code: "specification", label: "Specifications", assetType: "brochure" },
  { code: "approval", label: "Approval (CC / OC / NOC)", assetType: "brochure" },
  { code: "location_map", label: "Location map", assetType: "location_map" },
  { code: "legal", label: "Legal (agreement draft, title)", assetType: "brochure" },
  { code: "other_doc", label: "Other document", assetType: "brochure" },
] as const;

export type PhotoRole = (typeof PHOTO_ROLES)[number]["code"];
export type VideoRole = (typeof VIDEO_ROLES)[number]["code"];
export type DocRole = (typeof DOC_ROLES)[number]["code"];
export type MediaRole = PhotoRole | VideoRole | DocRole;

const ALL = [...PHOTO_ROLES, ...VIDEO_ROLES, ...DOC_ROLES] as const;
const BY_CODE = new Map<string, (typeof ALL)[number]>(ALL.map((r) => [r.code, r]));
/** Older roles written by the asset pipeline (shown with a readable label). */
const LEGACY_LABEL: Record<string, string> = { other: "Photo", location_map: "Location map" };

export function isMediaRole(s: string): s is MediaRole {
  return BY_CODE.has(s);
}
export function isDocRole(s: string): s is DocRole {
  return DOC_ROLES.some((r) => r.code === s);
}
export function isVideoRole(s: string): s is VideoRole {
  return VIDEO_ROLES.some((r) => r.code === s);
}
export function roleLabel(role: string): string {
  return BY_CODE.get(role)?.label ?? LEGACY_LABEL[role] ?? role.replace(/_/g, " ");
}
/** media_assets.asset_type for a role (the card hero and image pipeline read it); null for videos. */
export function assetTypeFor(role: string): string | null {
  return BY_CODE.get(role)?.assetType ?? "other";
}

/** Documents never shown to the public, whatever their rights (commercial or legal papers). */
export const INTERNAL_DOC_ROLES: ReadonlySet<string> = new Set(["price_sheet", "payment_plan", "legal", "approval"]);

/* ---------- Uploaded file types (magic bytes; never trust the browser's MIME type) ---------- */

export type SniffedFile = { mime: string; ext: string; kind: "image" | "pdf" | "video" };

/** Images, PDFs and the video containers phones and browsers record (MP4/MOV/3GP, WebM/Matroska). */
export function sniffUpload(buf: Uint8Array): SniffedFile | null {
  const ascii = (a: number, b: number) => String.fromCharCode(...buf.slice(a, b));
  if (buf.length >= 8 && buf[0] === 0x89 && ascii(1, 4) === "PNG") return { mime: "image/png", ext: "png", kind: "image" };
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { mime: "image/jpeg", ext: "jpg", kind: "image" };
  if (buf.length >= 12 && ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return { mime: "image/webp", ext: "webp", kind: "image" };
  if (buf.length >= 5 && ascii(0, 5) === "%PDF-") return { mime: "application/pdf", ext: "pdf", kind: "pdf" };
  if (buf.length >= 12 && ascii(4, 8) === "ftyp") {
    const brand = ascii(8, 12);
    if (/^(heic|heix|hevc|heim|heis|mif1|msf1)/.test(brand)) return { mime: "image/heic", ext: "heic", kind: "image" };
    if (/^avif/.test(brand)) return { mime: "image/avif", ext: "avif", kind: "image" };
    if (brand === "qt  ") return { mime: "video/quicktime", ext: "mov", kind: "video" };
    if (/^3g/.test(brand)) return { mime: "video/3gpp", ext: "3gp", kind: "video" };
    return { mime: "video/mp4", ext: "mp4", kind: "video" };
  }
  if (buf.length >= 4 && buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) return { mime: "video/webm", ext: "webm", kind: "video" };
  return null;
}

/** Upload size limits before compression (bytes). Videos are compressed after upload, so the raw limit is generous. */
export const MAX_UPLOAD_BYTES = { image: 40 * 1024 * 1024, pdf: 50 * 1024 * 1024, video: 1024 * 1024 * 1024 } as const;
/** Chunk size for uploads: under the proxy's 10 MB request-body buffer. */
export const UPLOAD_CHUNK_BYTES = 8 * 1024 * 1024;

export function formatBytes(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}
