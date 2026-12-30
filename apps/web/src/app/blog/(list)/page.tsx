import type { Metadata } from "next";
import Link from "next/link";
import { ContentPage } from "@/components/content/ContentPage";
import { PostCard } from "@/components/blog/PostCard";
import { Newspaper } from "@/components/icons";
import { BLOG_CATEGORIES, slugify } from "@/lib/content/content-schema";
import { listPublishedPosts, type BlogPost } from "@/lib/content/store";
import { pageMeta } from "@/lib/seo/page-meta";

export const dynamic = "force-dynamic";

const DESCRIPTION = "Guides and updates from Vantique Properties on MahaRERA, property due diligence and the Mumbai Metropolitan Region.";

export const metadata: Metadata = pageMeta({
  title: "Blog",
  description: DESCRIPTION,
  alternates: { canonical: "/blog", types: { "application/rss+xml": "/blog/rss.xml" } },
  openGraph: { title: "Blog · Vantique Properties", description: DESCRIPTION, url: "/blog", type: "website" },
});

export default async function BlogIndex({ searchParams }: { searchParams: Promise<{ topic?: string | string[] }> }) {
  const [all, sp] = await Promise.all([listPublishedPosts().catch((): BlogPost[] => []), searchParams]);
  const topics = BLOG_CATEGORIES.filter((c) => all.some((p) => p.category === c));
  const topic = topics.find((c) => slugify(c) === sp.topic) ?? null;
  const posts = topic ? all.filter((p) => p.category === topic) : all;
  const lead = !topic && posts.length > 3 ? posts[0] : null;
  const chip = (on: boolean) => `tap inline-flex items-center rounded-full border px-3.5 py-1.5 text-sm font-medium ${on ? "border-navy bg-navy text-on-accent" : "border-line bg-surface text-ink-2 hover:text-ink"}`;
  return (
    <ContentPage crumbs={[{ label: "Home", href: "/" }, { label: "Blog" }]} eyebrow="Blog" title="Guides and updates" description={DESCRIPTION} wide>
      {posts.length === 0 ? (
        <section className="rounded-lg border border-dashed border-line-strong bg-surface p-6 text-center" data-no-posts>
          <Newspaper size={24} className="mx-auto text-ink-3" aria-hidden />
          <h2 className="mt-2 font-display text-xl font-semibold text-ink">No posts yet</h2>
          <p className="mt-1 text-sm text-ink-2">Our first guides are on the way.</p>
        </section>
      ) : (
        <div className="space-y-6">
          {topics.length > 1 && (
            <nav aria-label="Topics" className="flex flex-wrap gap-2">
              <Link href="/blog" scroll={false} aria-current={topic ? undefined : "page"} className={chip(!topic)}>All</Link>
              {topics.map((c) => <Link key={c} href={`/blog?topic=${slugify(c)}`} scroll={false} aria-current={topic === c ? "page" : undefined} className={chip(topic === c)}>{c}</Link>)}
            </nav>
          )}
          {lead && <div data-post><PostCard post={lead} lead /></div>}
          <ul className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
            {posts.filter((p) => p !== lead).map((p) => <li key={p.id} data-post><PostCard post={p} /></li>)}
          </ul>
        </div>
      )}
    </ContentPage>
  );
}
