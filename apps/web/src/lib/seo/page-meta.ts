import type { Metadata } from "next";

export const SITE_NAME = "Vantique Properties";
const DEFAULT_IMAGE = { url: "/brand/vantique-logo-full.png", width: 3000, height: 1163, alt: SITE_NAME };

type OG = NonNullable<Metadata["openGraph"]>;

/**
 * Completes a page's metadata for social and answer-engine previews. Next replaces (does not merge) the root
 * layout's openGraph/twitter when a page sets its own, so every page that sets any must repeat siteName, locale and
 * the default image; pages that set none would otherwise share the home page's title. This fills them from the
 * page's title, description and canonical, keeping anything the page gave explicitly.
 */
export function pageMeta(meta: Metadata): Metadata {
  const t = meta.title;
  const absolute = t && typeof t === "object" && "absolute" in t ? t.absolute : undefined;
  const title = absolute ?? (typeof t === "string" ? `${t} · ${SITE_NAME}` : SITE_NAME);
  const description = meta.description ?? undefined;
  const canonical = meta.alternates?.canonical;
  const url = typeof canonical === "string" ? canonical : canonical instanceof URL ? canonical.toString() : undefined;
  const given = (meta.openGraph ?? {}) as OG & { images?: unknown };
  const images = given.images ?? [DEFAULT_IMAGE];
  const openGraph = {
    siteName: SITE_NAME,
    locale: "en_IN",
    type: "website",
    title,
    ...(description ? { description } : {}),
    ...(url ? { url } : {}),
    ...given,
    images,
  } as OG;
  const firstImage = Array.isArray(images) ? images[0] : images;
  const imageUrl = typeof firstImage === "string" || firstImage instanceof URL ? firstImage : (firstImage as { url?: string | URL })?.url;
  return {
    ...meta,
    openGraph,
    twitter: {
      card: "summary_large_image",
      title: (given.title as string | undefined) ?? title,
      ...(description ? { description } : {}),
      ...(imageUrl ? { images: [String(imageUrl)] } : {}),
      ...(meta.twitter ?? {}),
    },
  };
}
