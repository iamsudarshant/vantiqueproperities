"use client";

import { useActionState, useState } from "react";
import { CheckCircle, Eye, FloppyDisk, WarningCircle } from "@/components/icons";
import { btn, inputCls, labelCls } from "@/components/ui";
import { COVER_RIGHTS, COVER_RIGHTS_LABEL } from "@/lib/content/content-schema";
import { savePostAction, type FormState } from "../../actions";

export type PostFormInitial = {
  id: number | null; title: string; slug: string; excerpt: string; body: string; authorName: string; status: "draft" | "published"; publishedAt: string;
  coverAlt: string; coverCredit: string; coverRights: string; coverUrl: string | null;
};

function Err({ id, msg }: { id: string; msg?: string }) {
  return msg ? <p id={id} className="mt-1 text-xs font-medium text-danger">{msg}</p> : null;
}

export function PostForm({ initial, saved }: { initial: PostFormInitial; saved?: boolean }) {
  const [s, action, pending] = useActionState<FormState, FormData>(savePostAction, saved ? { ok: true, message: "Post saved." } : {});
  const v: Record<string, string> = s.values ?? (initial as unknown as Record<string, string>);
  const e = s.errors ?? {};
  const [removeCover, setRemoveCover] = useState(false);
  const field = (k: string) => ({ id: `post-${k}`, name: k, "aria-invalid": e[k] ? true : undefined, "aria-describedby": e[k] ? `post-${k}-err` : undefined });

  return (
    <form action={action} key={JSON.stringify(s.values ?? {})} className="space-y-6" aria-label="Blog post" noValidate>
      {s.message && (
        <p role={s.ok ? "status" : "alert"} className={`flex items-center gap-2 rounded-md px-3 py-2 text-sm font-medium ${s.ok ? "bg-verified-soft text-verified" : "bg-danger-soft text-danger"}`}>
          {s.ok ? <CheckCircle size={18} weight="fill" aria-hidden /> : <WarningCircle size={18} weight="fill" aria-hidden />}
          {s.message}
        </p>
      )}
      {initial.id && <input type="hidden" name="id" value={initial.id} />}

      <section className="space-y-5 rounded-lg border border-line bg-surface p-4 shadow-xs md:p-5">
        <div>
          <label htmlFor="post-title" className={labelCls}>Title</label>
          <input {...field("title")} defaultValue={v.title} maxLength={200} required className={`mt-1 ${inputCls}`} />
          <Err id="post-title-err" msg={e.title} />
        </div>
        <div className="grid gap-5 md:grid-cols-2">
          <div>
            <label htmlFor="post-slug" className={labelCls}>Slug</label>
            <input {...field("slug")} defaultValue={v.slug} maxLength={120} aria-describedby="post-slug-hint" className={`mt-1 ${inputCls}`} />
            <p id="post-slug-hint" className="mt-1 text-xs text-ink-2">The address: /blog/&lt;slug&gt;. Left blank, it is made from the title.</p>
            <Err id="post-slug-err" msg={e.slug} />
          </div>
          <div>
            <label htmlFor="post-authorName" className={labelCls}>Author display name</label>
            <input {...field("authorName")} defaultValue={v.authorName} maxLength={120} className={`mt-1 ${inputCls}`} />
            <Err id="post-authorName-err" msg={e.authorName} />
          </div>
        </div>
        <div>
          <label htmlFor="post-excerpt" className={labelCls}>Excerpt</label>
          <textarea {...field("excerpt")} rows={2} defaultValue={v.excerpt} maxLength={400} className={`mt-1 ${inputCls}`} />
          <Err id="post-excerpt-err" msg={e.excerpt} />
        </div>
        <div>
          <label htmlFor="post-body" className={labelCls}>Body (Markdown)</label>
          <textarea {...field("body")} rows={18} defaultValue={v.body} aria-describedby="post-body-hint" className={`mt-1 font-mono ${inputCls}`} />
          <p id="post-body-hint" className="mt-1 text-xs text-ink-2">
            ## Heading, **bold**, *italic*, [link](https://…), - lists, &gt; quotes. HTML is not rendered (it shows as text). Do not include statistics or claims you cannot source.
          </p>
          <Err id="post-body-err" msg={e.body} />
        </div>
      </section>

      <fieldset className="space-y-5 rounded-lg border border-line bg-surface p-4 shadow-xs md:p-5">
        <legend className="px-1 font-display text-lg font-semibold text-ink">Cover image (optional)</legend>
        {initial.coverUrl && !removeCover && (
          // eslint-disable-next-line @next/next/no-img-element -- admin preview of an uploaded file
          <img src={initial.coverUrl} alt="Current cover" className="max-h-48 rounded-md border border-line object-cover" />
        )}
        {initial.coverUrl && (
          <label className="flex items-center gap-2 text-sm text-ink-2">
            <input type="checkbox" name="removeCover" checked={removeCover} onChange={(ev) => setRemoveCover(ev.target.checked)} className="h-5 w-5 accent-accent" />
            Remove the current cover
          </label>
        )}
        <div>
          <label htmlFor="post-cover" className={labelCls}>{initial.coverUrl ? "Replace with an upload" : "Upload"}</label>
          <input id="post-cover" name="cover" type="file" accept="image/png,image/jpeg,image/webp" aria-describedby="post-cover-hint" aria-invalid={e.cover ? true : undefined} className={`mt-1 ${inputCls}`} />
          <p id="post-cover-hint" className="mt-1 text-xs text-ink-2">PNG, JPEG or WebP, at least 600 px wide, up to 8 MB. Converted to WebP; metadata removed. Only upload images you have the right to use.</p>
          <Err id="post-cover-err" msg={e.cover} />
        </div>
        <div className="grid gap-5 md:grid-cols-2">
          <div>
            <label htmlFor="post-coverRights" className={labelCls}>Image rights</label>
            <select {...field("coverRights")} defaultValue={v.coverRights} className={`mt-1 ${inputCls}`}>
              <option value="">Choose…</option>
              {COVER_RIGHTS.map((r) => <option key={r} value={r}>{COVER_RIGHTS_LABEL[r]}</option>)}
            </select>
            <Err id="post-coverRights-err" msg={e.coverRights} />
          </div>
          <div>
            <label htmlFor="post-coverCredit" className={labelCls}>Credit line</label>
            <input {...field("coverCredit")} defaultValue={v.coverCredit} maxLength={300} placeholder="e.g. Photo: name / source, licence" className={`mt-1 ${inputCls}`} />
            <Err id="post-coverCredit-err" msg={e.coverCredit} />
          </div>
        </div>
        <div>
          <label htmlFor="post-coverAlt" className={labelCls}>Image description (alt text)</label>
          <input {...field("coverAlt")} defaultValue={v.coverAlt} maxLength={250} className={`mt-1 ${inputCls}`} />
          <Err id="post-coverAlt-err" msg={e.coverAlt} />
        </div>
      </fieldset>

      <fieldset className="grid gap-5 rounded-lg border border-line bg-surface p-4 shadow-xs md:grid-cols-2 md:p-5">
        <legend className="px-1 font-display text-lg font-semibold text-ink">Publishing</legend>
        <div>
          <label htmlFor="post-status" className={labelCls}>Status</label>
          <select {...field("status")} defaultValue={v.status} className={`mt-1 ${inputCls}`}>
            <option value="draft">Draft (not public)</option>
            <option value="published">Published</option>
          </select>
          <Err id="post-status-err" msg={e.status} />
        </div>
        <div>
          <label htmlFor="post-publishedAt" className={labelCls}>Published date</label>
          <input {...field("publishedAt")} type="date" defaultValue={v.publishedAt} aria-describedby="post-publishedAt-hint" className={`mt-1 ${inputCls}`} />
          <p id="post-publishedAt-hint" className="mt-1 text-xs text-ink-2">Blank = now when you publish. A future date schedules the post.</p>
          <Err id="post-publishedAt-err" msg={e.publishedAt} />
        </div>
      </fieldset>

      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" disabled={pending} className={btn({ variant: "primary" })}>
          <FloppyDisk size={18} aria-hidden />
          {pending ? "Saving…" : "Save post"}
        </button>
        {initial.id && initial.status === "published" && (
          <a href={`/blog/${initial.slug}`} target="_blank" rel="noopener" className={btn({ variant: "secondary" })}><Eye size={18} aria-hidden />View public page</a>
        )}
      </div>
    </form>
  );
}
