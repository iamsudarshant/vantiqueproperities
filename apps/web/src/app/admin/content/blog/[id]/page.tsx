import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/admin/Page";
import { SubmitButton } from "@/components/admin/FormControls";
import { Trash } from "@/components/icons";
import { requireRole } from "@/lib/authz";
import { adminGetPost } from "@/lib/content/store";
import { deletePostAction } from "../../actions";
import { PostForm, type PostFormInitial } from "./PostForm";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Edit post" };

export default async function EditPostPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ saved?: string }> }) {
  await requireRole("editor");
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  const isNew = id === "new";
  const post = isNew ? null : /^\d{1,15}$/.test(id) ? await adminGetPost(Number(id)) : null;
  if (!isNew && !post) notFound();
  const initial: PostFormInitial = post
    ? {
        id: post.id, title: post.title, slug: post.slug, excerpt: post.excerpt ?? "", body: post.body, authorName: post.authorName ?? "", status: post.status,
        publishedAt: post.publishedAt?.slice(0, 10) ?? "", coverAlt: post.cover?.alt ?? "", coverCredit: post.cover?.credit ?? "", coverRights: post.cover?.rights ?? "",
        coverUrl: post.cover?.url ?? null,
        category: post.category ?? "", tags: post.tags.join(", "), metaTitle: post.metaTitle ?? "", metaDescription: post.metaDescription ?? "", featured: post.featured ? "1" : "",
      }
    : { id: null, title: "", slug: "", excerpt: "", body: "", authorName: "", status: "draft", publishedAt: "", coverAlt: "", coverCredit: "", coverRights: "", coverUrl: null, category: "", tags: "", metaTitle: "", metaDescription: "", featured: "" };
  return (
    <div className="space-y-6">
      <PageHeader back={{ href: "/admin/content/blog", label: "Blog posts" }} title={post ? post.title : "New post"} description={post ? `/blog/${post.slug}` : "Saved as a draft unless you choose Published."} />
      <PostForm initial={initial} saved={sp.saved === "1"} />
      {post && (
        <>
          <form action={deletePostAction} className="border-t border-line pt-6">
            <input type="hidden" name="id" value={post.id} />
            <SubmitButton variant="danger" pendingLabel="Deleting…" confirm="Delete this post permanently?" icon={<Trash size={16} aria-hidden />}>Delete post</SubmitButton>
          </form>
        </>
      )}
    </div>
  );
}
