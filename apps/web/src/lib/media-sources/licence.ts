/**
 * Licence handling for third-party (open-licence) images. Only licences that allow republishing on a commercial
 * property site with attribution are accepted: CC0, public domain marks, CC BY and CC BY-SA (any version).
 * NonCommercial (NC), NoDerivatives (ND), GFDL-only, "fair use" and anything unrecognised are refused.
 */

export type OpenRights = "cc_licence" | "public_domain";

export type LicenceVerdict =
  | { ok: true; rights: OpenRights; short: string; url: string | null; attributionRequired: boolean }
  | { ok: false; short: string; reason: string };

const clean = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();

/** Classify a licence from its short name (e.g. "CC BY-SA 4.0") and/or URL. */
export function classifyLicence(shortRaw: string | null | undefined, urlRaw?: string | null): LicenceVerdict {
  const short = clean(shortRaw);
  const url = clean(urlRaw) || null;
  const s = `${short} ${url ?? ""}`.toLowerCase();
  if (!s.trim()) return { ok: false, short: "unknown", reason: "no licence recorded" };
  if (/fair[ _-]?use|non-?free|all rights reserved/.test(s)) return { ok: false, short: short || "non-free", reason: "not a free licence" };
  if (/\bnc\b|non-?commercial|by-nc/.test(s)) return { ok: false, short, reason: "NonCommercial licence: not allowed on a commercial site" };
  if (/\bnd\b|no-?deriv|by-nd/.test(s)) return { ok: false, short, reason: "NoDerivatives licence: resizing/cropping would breach it" };
  if (/\bcc0\b|publicdomain\/zero|creative commons zero/.test(s)) return { ok: true, rights: "public_domain", short: short || "CC0", url, attributionRequired: false };
  if (/public ?domain|\bpd\b|\bpd-|publicdomain\/mark/.test(s)) return { ok: true, rights: "public_domain", short: short || "Public domain", url, attributionRequired: false };
  if (/cc[ -]by[ -]sa|by-sa|attribution[- ]share ?alike/.test(s)) return { ok: true, rights: "cc_licence", short: short || "CC BY-SA", url, attributionRequired: true };
  if (/cc[ -]by\b|licenses\/by\//.test(s)) return { ok: true, rights: "cc_licence", short: short || "CC BY", url, attributionRequired: true };
  if (/gfdl|gnu free documentation/.test(s)) return { ok: false, short, reason: "GFDL-only: requires the full licence text with every copy" };
  return { ok: false, short: short || "unknown", reason: `unrecognised licence "${short || url}"` };
}

/** Attribution line shown with the image (the public page prefixes "©"). Kept within media_assets.attribution (500). */
export function attributionLine(o: { author?: string | null; licence: string; via: string }): string {
  const author = clean(o.author) || "Unknown author";
  return `${author} · ${o.licence} · via ${o.via}`.slice(0, 500);
}
