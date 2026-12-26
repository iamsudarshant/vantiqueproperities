/** Media validation helpers (pure; unit-tested). */

export const RIGHTS = ["owned", "licensed", "developer_permission", "public_domain", "cc_licence", "platform_embed", "link_only", "unknown"] as const;
export type Rights = (typeof RIGHTS)[number];
export const PUBLIC_RIGHTS: ReadonlySet<Rights> = new Set(["owned", "licensed", "developer_permission", "public_domain", "cc_licence", "platform_embed"]);

/**
 * Rights values written by the asset pipeline (migration 011). Not editor-selectable: official assets become public
 * only when an editor sets display_approved (see the generated media_assets.is_public), third-party ones never.
 */
export const PIPELINE_RIGHTS = ["official_regulatory", "official_builder", "third_party_reference_only"] as const;
export type AnyRights = Rights | (typeof PIPELINE_RIGHTS)[number];

export const RIGHTS_LABEL: Record<AnyRights, string> = {
  official_regulatory: "Official regulatory document (shown only after editor approval)",
  official_builder: "Developer's official material (shown only after editor approval)",
  third_party_reference_only: "Third-party — reference only, never displayed",
  owned: "Our own (we created it)",
  licensed: "Licensed (paid/contract)",
  developer_permission: "Developer gave written permission",
  public_domain: "Public domain",
  cc_licence: "Creative Commons licence",
  platform_embed: "Official platform embed (e.g. developer's YouTube)",
  link_only: "Link only — do not display",
  unknown: "Unknown — do not display",
};

/** Detect file type from magic bytes (never trust the browser-supplied MIME type). */
export function sniffType(buf: Uint8Array): { mime: string; ext: string; kind: "image" | "pdf" } | null {
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return { mime: "image/png", ext: "png", kind: "image" };
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { mime: "image/jpeg", ext: "jpg", kind: "image" };
  if (buf.length >= 12 && String.fromCharCode(...buf.slice(0, 4)) === "RIFF" && String.fromCharCode(...buf.slice(8, 12)) === "WEBP") return { mime: "image/webp", ext: "webp", kind: "image" };
  if (buf.length >= 5 && String.fromCharCode(...buf.slice(0, 5)) === "%PDF-") return { mime: "application/pdf", ext: "pdf", kind: "pdf" };
  return null;
}

/** Image dimensions for PNG/JPEG/WebP (VP8/VP8L/VP8X); null if unknown. */
export function imageSize(buf: Uint8Array): { width: number; height: number } | null {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (buf[0] === 0x89 && buf.length >= 24) return { width: dv.getUint32(16), height: dv.getUint32(20) };
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) return null;
      const marker = buf[i + 1];
      const len = dv.getUint16(i + 2);
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { height: dv.getUint16(i + 5), width: dv.getUint16(i + 7) };
      i += 2 + len;
    }
    return null;
  }
  if (String.fromCharCode(...buf.slice(0, 4)) === "RIFF" && buf.length >= 30) {
    const chunk = String.fromCharCode(...buf.slice(12, 16));
    if (chunk === "VP8X") return { width: 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16)), height: 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16)) };
    if (chunk === "VP8 ") return { width: dv.getUint16(26, true) & 0x3fff, height: dv.getUint16(28, true) & 0x3fff };
    if (chunk === "VP8L") {
      const b = dv.getUint32(21, true);
      return { width: (b & 0x3fff) + 1, height: ((b >> 14) & 0x3fff) + 1 };
    }
  }
  return null;
}

/** Accepts only YouTube video URLs; returns the 11-char video id. */
export function youtubeId(url: string): string | null {
  try {
    const u = new URL(url.trim());
    const host = u.hostname.replace(/^www\.|^m\./, "");
    let id: string | null = null;
    if (host === "youtu.be") id = u.pathname.slice(1);
    else if (host === "youtube.com" || host === "youtube-nocookie.com") {
      if (u.pathname === "/watch") id = u.searchParams.get("v");
      else {
        const m = u.pathname.match(/^\/(?:embed|shorts|live)\/([^/?#]+)/);
        id = m?.[1] ?? null;
      }
    }
    return id && /^[A-Za-z0-9_-]{11}$/.test(id) ? id : null;
  } catch {
    return null;
  }
}
