import type { Metadata } from "next";
import Link from "next/link";
import { Badge, PageHeader, tableCls, tableWrapCls, tbodyCls, tdCls, thCls } from "@/components/admin/Page";
import { TableFilters } from "@/components/admin/TableFilters";
import { Newspaper, Plus } from "@/components/icons";
import { btn, EmptyState } from "@/components/ui";
import { requireRole } from "@/lib/authz";
import { formatLongDate } from "@/lib/content/dates";
import { BLOG_CATEGORIES } from "@/lib/content/content-schema";
import { adminListPosts, type BlogPost } from "@/lib/content/store";
import { duplicatePostAction, setPostStatusAction } from "../actions";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Blog posts" };

type Params = { deleted?: string; q?: string; status?: string; category?: string; sort?: string };
const statusOf = (p: BlogPost) => (p.status === "draft" ? "draft" : p.live ? "published" : "scheduled");
const linkBtn = "tap rounded-sm text-sm font-medium text-accent underline-offset-2 hover:underline";

export default async function AdminBlogList({ searchParams }: { searchParams: Promise<Params> }) {
  await requireRole("editor");
  const [all, sp] = await Promise.all([adminListPosts(), searchParams]);
  const one = (v: unknown) => (typeof v === "string" ? v.slice(0, 100) : "");
  const values = Object.fromEntries((["q", "status", "category", "sort"] as const).map((k) => [k, one(sp[k])]).filter(([, v]) => v));
  const q = (values.q ?? "").toLowerCase();
  const posts = all.filter((p) =>
    (!q || `${p.title} ${p.slug} ${p.tags.join(" ")} ${p.excerpt ?? ""}`.toLowerCase().includes(q)) &&
    (!values.status || statusOf(p) === values.status) && (!values.category || p.category === values.category));
  if (values.sort === "views") posts.sort((a, b) => b.views - a.views);
  const count = (s: string) => all.filter((p) => statusOf(p) === s).length;
  return (
    <div className="space-y-6">
      <PageHeader
        title="Blog posts"
        description="Drafts are never public. A published post with a future date stays hidden until that date."
        actions={<Link href="/admin/content/blog/new" className={btn({ variant: "primary" })}><Plus size={18} aria-hidden />New post</Link>}
      />
      {sp.deleted && <p role="status" className="rounded-md bg-verified-soft px-3 py-2 text-sm font-medium text-verified">Post deleted.</p>}
      <dl className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {([["Published", count("published")], ["Scheduled", count("scheduled")], ["Drafts", count("draft")], ["Total views", all.reduce((n, p) => n + p.views, 0)]] as const).map(([k, n]) => (
          <div key={k} className="rounded-lg border border-line bg-surface p-4 shadow-xs">
            <dt className="text-sm text-ink-2">{k}</dt>
            <dd className="mt-1 font-display text-2xl font-semibold tabular-nums text-ink">{n.toLocaleString("en-IN")}</dd>
          </div>
        ))}
      </dl>
      <TableFilters
        label="Filter posts"
        values={values}
        resultLabel={`${posts.length} of ${all.length} posts`}
        fields={[
          { kind: "search", label: "Search", placeholder: "Title, tag or address" },
          { kind: "select", name: "status", label: "Status", options: [{ value: "published", label: "Published" }, { value: "scheduled", label: "Scheduled" }, { value: "draft", label: "Draft" }] },
          { kind: "select", name: "category", label: "Category", options: BLOG_CATEGORIES.map((c) => ({ value: c, label: c })) },
          { kind: "select", name: "sort", label: "Order", allLabel: "Last updated", options: [{ value: "views", label: "Most viewed" }] },
        ]}
      />
      {posts.length === 0 ? (
        <EmptyState icon={Newspaper} title={all.length ? "No posts match" : "No posts yet"}>{all.length ? "Clear the filters to see every post." : "Create the first post with “New post”."}</EmptyState>
      ) : (
        <div className={tableWrapCls}>
          <table className={tableCls}>
            <thead>
              <tr>{["Title", "Category", "Status", "Published", "Views", "Actions"].map((h) => <th key={h} scope="col" className={thCls}>{h}</th>)}</tr>
            </thead>
            <tbody className={tbodyCls}>
              {posts.map((p) => {
                const st = statusOf(p);
                return (
                  <tr key={p.id} data-post-row={p.slug}>
                    <td className={tdCls}>
                      <Link href={`/admin/content/blog/${p.id}`} className="font-medium text-ink underline-offset-2 hover:underline">{p.title}</Link>
                      <div className="text-xs text-ink-3">/blog/{p.slug}{p.featured && " · featured"}</div>
                    </td>
                    <td className={`${tdCls} whitespace-nowrap`}>{p.category ?? "–"}</td>
                    <td className={tdCls}>{st === "draft" ? <Badge tone="neutral">Draft</Badge> : st === "scheduled" ? <Badge tone="info">Scheduled</Badge> : <Badge tone="verified">Published</Badge>}</td>
                    <td className={`${tdCls} whitespace-nowrap`}>{formatLongDate(p.publishedAt) ?? "–"}</td>
                    <td className={`${tdCls} tabular-nums`}>{p.views.toLocaleString("en-IN")}</td>
                    <td className={tdCls}>
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                        <form action={setPostStatusAction}>
                          <input type="hidden" name="id" value={p.id} />
                          <input type="hidden" name="status" value={p.status === "draft" ? "published" : "draft"} />
                          <button type="submit" className={linkBtn} aria-label={`${p.status === "draft" ? "Publish" : "Unpublish"} ${p.title}`}>{p.status === "draft" ? "Publish" : "Unpublish"}</button>
                        </form>
                        <form action={duplicatePostAction}>
                          <input type="hidden" name="id" value={p.id} />
                          <button type="submit" className={linkBtn} aria-label={`Duplicate ${p.title}`}>Duplicate</button>
                        </form>
                        {st === "published" && <a href={`/blog/${p.slug}`} target="_blank" rel="noopener" className={linkBtn} aria-label={`View ${p.title}`}>View</a>}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
