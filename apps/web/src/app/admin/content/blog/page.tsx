import type { Metadata } from "next";
import Link from "next/link";
import { Badge, PageHeader, tableCls, tableWrapCls, tbodyCls, tdCls, thCls } from "@/components/admin/Page";
import { Newspaper, Plus } from "@/components/icons";
import { btn, EmptyState } from "@/components/ui";
import { requireRole } from "@/lib/authz";
import { formatLongDate } from "@/lib/content/dates";
import { adminListPosts } from "@/lib/content/store";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Blog posts" };

export default async function AdminBlogList({ searchParams }: { searchParams: Promise<{ deleted?: string }> }) {
  await requireRole("editor");
  const [posts, sp] = await Promise.all([adminListPosts(), searchParams]);
  return (
    <div className="space-y-6">
      <PageHeader
        back={{ href: "/admin/content", label: "Site content" }}
        title="Blog posts"
        description="Drafts are never public. A published post with a future date stays hidden until that date."
        actions={<Link href="/admin/content/blog/new" className={btn({ variant: "primary" })}><Plus size={18} aria-hidden />New post</Link>}
      />
      {sp.deleted && <p role="status" className="rounded-md bg-verified-soft px-3 py-2 text-sm font-medium text-verified">Post deleted.</p>}
      {posts.length === 0 ? (
        <EmptyState icon={Newspaper} title="No posts yet">Create the first post with “New post”.</EmptyState>
      ) : (
        <div className={tableWrapCls}>
          <table className={tableCls}>
            <thead>
              <tr><th scope="col" className={thCls}>Title</th><th scope="col" className={thCls}>Status</th><th scope="col" className={thCls}>Published</th><th scope="col" className={thCls}>Updated</th></tr>
            </thead>
            <tbody className={tbodyCls}>
              {posts.map((p) => {
                const scheduled = p.status === "published" && !p.live;
                return (
                  <tr key={p.id} data-post-row={p.slug}>
                    <td className={tdCls}>
                      <Link href={`/admin/content/blog/${p.id}`} className="font-medium text-ink underline-offset-2 hover:underline">{p.title}</Link>
                      <div className="text-xs text-ink-3">/blog/{p.slug}</div>
                    </td>
                    <td className={tdCls}>{p.status === "draft" ? <Badge tone="neutral">Draft</Badge> : scheduled ? <Badge tone="info">Scheduled</Badge> : <Badge tone="verified">Published</Badge>}</td>
                    <td className={`${tdCls} whitespace-nowrap`}>{formatLongDate(p.publishedAt) ?? "—"}</td>
                    <td className={`${tdCls} whitespace-nowrap`}>{formatLongDate(p.updatedAt) ?? "—"}</td>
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
