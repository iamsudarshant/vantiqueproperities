import type { Metadata } from "next";
import Link from "next/link";
import { ContentPage } from "@/components/content/ContentPage";
import { Newspaper } from "@/components/icons";
import { formatLongDate } from "@/lib/content/dates";
import { readingMinutes } from "@/lib/content/markdown";
import { listPublishedPosts, type BlogPost } from "@/lib/content/store";
import { optimizedSrc, optimizedSrcSet } from "@/lib/image-url";
import { pageMeta } from "@/lib/seo/page-meta";

export const dynamic = "force-dynamic";

const DESCRIPTION = "Guides and updates from Vantique Properties on MahaRERA, property due diligence and the Mumbai Metropolitan Region.";

export const metadata: Metadata = pageMeta({
  title: "Blog",
  description: DESCRIPTION,
  alternates: { canonical: "/blog", types: { "application/rss+xml": "/blog/rss.xml" } },
  openGraph: { title: "Blog · Vantique Properties", description: DESCRIPTION, url: "/blog", type: "website" },
});

export default async function BlogIndex() {
  const posts = await listPublishedPosts().catch((): BlogPost[] => []);
  return (
    <ContentPage crumbs={[{ label: "Home", href: "/" }, { label: "Blog" }]} eyebrow="Blog" title="Guides and updates" description={DESCRIPTION} wide>
      {posts.length === 0 ? (
        <section className="rounded-lg border border-dashed border-line-strong bg-surface p-6 text-center" data-no-posts>
          <Newspaper size={24} className="mx-auto text-ink-3" aria-hidden />
          <h2 className="mt-2 font-display text-xl font-semibold text-ink">No posts yet</h2>
          <p className="mt-1 text-sm text-ink-2">Our first guides are on the way.</p>
        </section>
      ) : (
        <ul className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
          {posts.map((p) => (
            <li key={p.id} className="relative flex flex-col overflow-hidden rounded-lg border border-line bg-surface shadow-xs transition-shadow duration-150 focus-within:shadow-sm hover:shadow-sm" data-post>
              {p.cover && (
                // eslint-disable-next-line @next/next/no-img-element -- uploaded WebP already sized; storage may be local or S3
                <img src={optimizedSrc(p.cover.url, 640)} srcSet={optimizedSrcSet(p.cover.url, [384, 640, 1080])} sizes="(min-width: 1024px) 33vw, (min-width: 640px) 50vw, 100vw" decoding="async" alt="" width={p.cover.width ?? undefined} height={p.cover.height ?? undefined} loading="lazy" className="aspect-[16/9] w-full object-cover" />
              )}
              <div className="flex flex-1 flex-col p-5">
                {p.publishedAt && <p className="text-xs text-ink-3"><time dateTime={p.publishedAt.slice(0, 10)}>{formatLongDate(p.publishedAt)}</time> · {readingMinutes(p.body)} min read</p>}
                <h2 className="mt-2 font-display text-xl font-semibold leading-snug text-ink">
                  <Link href={`/blog/${p.slug}`} className="rounded-sm after:absolute after:inset-0 after:content-[''] hover:underline">{p.title}</Link>
                </h2>
                {p.excerpt && <p className="mt-2 text-sm leading-relaxed text-ink-2">{p.excerpt}</p>}
              </div>
            </li>
          ))}
        </ul>
      )}
    </ContentPage>
  );
}
