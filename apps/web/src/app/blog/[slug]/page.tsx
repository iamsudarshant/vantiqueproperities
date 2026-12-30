import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { BlogViewBeacon } from "@/components/blog/BlogViewBeacon";
import { PostCard } from "@/components/blog/PostCard";
import { ShareRow } from "@/components/blog/ShareRow";
import { JsonLd } from "@/components/content/JsonLd";
import { Markdown } from "@/components/content/Markdown";
import { ArrowLeft } from "@/components/icons";
import { Breadcrumbs } from "@/components/project/Breadcrumbs";
import { formatLongDate } from "@/lib/content/dates";
import { markdownToText, outline, readingMinutes } from "@/lib/content/markdown";
import { getPublishedPost, relatedPosts, type BlogPost } from "@/lib/content/store";
import { COVER_RIGHTS_LABEL } from "@/lib/content/content-schema";
import { DATA_DISCLAIMER } from "@/lib/dd/source-label";
import { optimizedSrc, optimizedSrcSet } from "@/lib/image-url";
import { pageMeta } from "@/lib/seo/page-meta";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ slug: string }> };

const SITE = (process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000").replace(/\/$/, "");
const iso = (dt: string) => `${dt.replace(" ", "T")}Z`;
const describe = (p: { metaDescription: string | null; excerpt: string | null; body: string }) => (p.metaDescription ?? p.excerpt ?? markdownToText(p.body)).slice(0, 300);

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const p = await getPublishedPost(slug).catch(() => null);
  if (!p) return { title: "Post not found", robots: { index: false } };
  const description = describe(p);
  return pageMeta({
    title: p.metaTitle ?? p.title,
    description,
    keywords: p.tags.length ? p.tags : undefined,
    alternates: { canonical: `/blog/${p.slug}` },
    openGraph: {
      title: p.title, description, type: "article", url: `/blog/${p.slug}`,
      publishedTime: p.publishedAt ? iso(p.publishedAt) : undefined, modifiedTime: iso(p.updatedAt),
      authors: p.authorName ? [p.authorName] : undefined,
      ...(p.cover ? { images: [{ url: p.cover.url, width: p.cover.width ?? undefined, height: p.cover.height ?? undefined, alt: p.cover.alt ?? p.title }] } : {}),
    },
  });
}

export default async function BlogPostPage({ params }: Props) {
  const { slug } = await params;
  const p = await getPublishedPost(slug).catch(() => null);
  if (!p) notFound();
  const related = await relatedPosts(p).catch((): BlogPost[] => []);
  const contents = outline(p.body);
  const byCompany = !p.authorName || p.authorName.startsWith("Vantique");
  const abs = (u: string) => (u.startsWith("http") ? u : `${SITE}${u}`);
  return (
    <main className="mx-auto max-w-3xl px-4 py-8 pb-24 md:py-12">
      <BlogViewBeacon postId={p.id} />
      <JsonLd
        data={{
          "@context": "https://schema.org",
          "@type": "Article",
          headline: p.title,
          description: describe(p),
          datePublished: p.publishedAt ? iso(p.publishedAt) : undefined,
          dateModified: iso(p.updatedAt),
          mainEntityOfPage: `${SITE}/blog/${p.slug}`,
          ...(p.cover ? { image: [abs(p.cover.url)] } : {}),
          author: byCompany ? { "@type": "Organization", name: "Vantique Properties" } : { "@type": "Person", name: p.authorName },
          publisher: { "@type": "Organization", name: "Vantique Properties", logo: { "@type": "ImageObject", url: `${SITE}/brand/vantique-logo-full.png` } },
        }}
      />
      <Breadcrumbs items={[{ label: "Home", href: "/" }, { label: "Blog", href: "/blog" }, { label: p.title }]} />
      <article className="mt-4">
        <header>
          <p className="text-xs font-semibold uppercase tracking-[0.12em] text-accent">{p.category ?? "Blog"}</p>
          <h1 className="mt-1.5 font-display text-[30px] font-semibold leading-tight tracking-tight text-ink md:text-[40px]">{p.title}</h1>
          <span aria-hidden className="mt-3 block h-0.5 w-10 rounded-full bg-accent" />
          <p className="mt-3 text-sm text-ink-2">
            {p.authorName && <>By <span className="font-medium text-ink">{p.authorName}</span> · </>}
            {p.publishedAt && <time dateTime={p.publishedAt.slice(0, 10)}>{formatLongDate(p.publishedAt)}</time>} · {readingMinutes(p.body)} min read
          </p>
          {p.excerpt && <p className="mt-4 text-lg leading-relaxed text-ink-2">{p.excerpt}</p>}
        </header>
        {p.cover && (
          <figure className="mt-6 overflow-hidden rounded-lg border border-line bg-surface">
            {/* eslint-disable-next-line @next/next/no-img-element -- uploaded WebP already sized; storage may be local or S3 */}
            <img src={optimizedSrc(p.cover.url, 1200)} srcSet={optimizedSrcSet(p.cover.url, [640, 1080, 1200])} sizes="(min-width: 768px) 768px, 100vw" fetchPriority="high" alt={p.cover.alt ?? ""} width={p.cover.width ?? undefined} height={p.cover.height ?? undefined} className="w-full object-cover" />
            {p.cover.credit && (
              <figcaption className="px-3 py-1.5 text-xs text-ink-3">
                Image: {p.cover.credit}{p.cover.rights ? ` (${COVER_RIGHTS_LABEL[p.cover.rights]})` : ""}
              </figcaption>
            )}
          </figure>
        )}
        {contents.length >= 3 && (
          <nav aria-label="In this article" className="mt-8 rounded-lg border border-line bg-surface p-4 md:p-5">
            <p className="font-display text-base font-semibold text-ink">In this article</p>
            <ol className="mt-2 space-y-1.5 text-sm">
              {contents.map((h) => <li key={h.id}><a href={`#${h.id}`} className="text-ink-2 underline-offset-2 hover:text-accent hover:underline">{h.text}</a></li>)}
            </ol>
          </nav>
        )}
        <Markdown source={p.body} className="mt-8" />
        <div className="mt-10"><ShareRow url={`${SITE}/blog/${p.slug}`} title={p.title} /></div>
        <p className="mt-10 border-t border-line pt-4 text-xs leading-relaxed text-ink-3" data-disclaimer>{DATA_DISCLAIMER}</p>
      </article>
      {related.length > 0 && (
        <section aria-labelledby="related" className="mt-12">
          <h2 id="related" className="font-display text-2xl font-semibold text-ink">Read next</h2>
          <ul className="mt-4 grid gap-5 sm:grid-cols-2 md:grid-cols-3">{related.map((r) => <li key={r.id}><PostCard post={r} /></li>)}</ul>
        </section>
      )}
      <p className="mt-8">
        <Link href="/blog" className="tap inline-flex items-center gap-1.5 rounded-md text-sm font-semibold text-accent hover:underline">
          <ArrowLeft size={16} aria-hidden /> All posts
        </Link>
      </p>
    </main>
  );
}
