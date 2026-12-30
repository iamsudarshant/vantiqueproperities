import Link from "next/link";
import { formatLongDate } from "@/lib/content/dates";
import { readingMinutes } from "@/lib/content/markdown";
import type { BlogPost } from "@/lib/content/store";
import { optimizedSrc, optimizedSrcSet } from "@/lib/image-url";

/** One post in a grid; `lead` is the wide card at the top of the blog. */
export function PostCard({ post: p, lead = false }: { post: BlogPost; lead?: boolean }) {
  return (
    <article className={`relative flex h-full flex-col overflow-hidden rounded-lg border border-line bg-surface shadow-xs transition-shadow duration-150 focus-within:shadow-sm hover:shadow-sm ${lead ? "md:grid md:grid-cols-2" : ""}`}>
      {p.cover && (
        // eslint-disable-next-line @next/next/no-img-element -- uploaded WebP already sized; storage may be local or S3
        <img src={optimizedSrc(p.cover.url, 640)} srcSet={optimizedSrcSet(p.cover.url, [384, 640, 1080])} sizes={lead ? "(min-width: 768px) 50vw, 100vw" : "(min-width: 1024px) 33vw, (min-width: 640px) 50vw, 100vw"} decoding="async" alt="" width={p.cover.width ?? undefined} height={p.cover.height ?? undefined} loading={lead ? "eager" : "lazy"} className={`aspect-[16/9] w-full object-cover ${lead ? "md:h-full" : ""}`} />
      )}
      <div className={`flex flex-1 flex-col p-5 ${lead ? "md:justify-center md:p-8" : ""}`}>
        {p.category && <p className="text-xs font-semibold text-accent">{p.category}</p>}
        <h2 className={`mt-1.5 font-display font-semibold leading-snug text-ink ${lead ? "text-2xl md:text-3xl" : "text-xl"}`}>
          <Link href={`/blog/${p.slug}`} className="rounded-sm after:absolute after:inset-0 after:content-[''] hover:underline">{p.title}</Link>
        </h2>
        {p.excerpt && <p className={`mt-2 leading-relaxed text-ink-2 ${lead ? "text-base" : "text-sm"}`}>{p.excerpt}</p>}
        {p.publishedAt && <p className="mt-auto pt-4 text-xs text-ink-3"><time dateTime={p.publishedAt.slice(0, 10)}>{formatLongDate(p.publishedAt)}</time> · {readingMinutes(p.body)} min read</p>}
      </div>
    </article>
  );
}
