"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { assertRole } from "@/lib/authz";
import { saveSiteSettings } from "@/lib/content/settings";
import { SETTING_KEYS } from "@/lib/content/settings-schema";
import { deleteCareer, deletePost, duplicatePost, MAX_COVER_BYTES, saveBodyImage, saveCareer, savePost, setPostStatus } from "@/lib/content/store";

export type FormState = { ok?: boolean; message?: string; errors?: Record<string, string>; values?: Record<string, string> };

const PUBLIC_PATHS = ["/about", "/contact", "/privacy", "/terms", "/disclaimer", "/careers", "/blog"];
const revalidatePublic = () => PUBLIC_PATHS.forEach((p) => revalidatePath(p));

const str = (form: FormData, k: string) => {
  const v = form.get(k);
  return typeof v === "string" ? v : "";
};

/** Settings: editor or admin; every change is audited (site_settings.update). */
export async function saveSettingsAction(_: FormState, form: FormData): Promise<FormState> {
  let me;
  try {
    me = await assertRole("editor");
  } catch {
    return { ok: false, message: "Not authorised." };
  }
  const input = Object.fromEntries(SETTING_KEYS.map((k) => [k, str(form, k)]));
  const r = await saveSiteSettings(input, me.id);
  if (!r.ok) return { ok: false, message: "Please fix the highlighted settings.", errors: r.errors, values: input };
  revalidatePath("/admin/content");
  revalidatePublic();
  return { ok: true, message: r.changed.length ? `Saved ${r.changed.length} change${r.changed.length === 1 ? "" : "s"}.` : "No changes." };
}

const parseId = (raw: string): number | null => (/^\d{1,15}$/.test(raw) && Number(raw) > 0 ? Number(raw) : null);

export async function savePostAction(_: FormState, form: FormData): Promise<FormState> {
  let me;
  try {
    me = await assertRole("editor");
  } catch {
    return { ok: false, message: "Not authorised." };
  }
  const id = parseId(str(form, "id"));
  const values = Object.fromEntries(["title", "slug", "excerpt", "body", "authorName", "status", "publishedAt", "coverAlt", "coverCredit", "coverRights", "category", "tags", "metaTitle", "metaDescription", "featured"].map((k) => [k, str(form, k)]));
  const file = form.get("cover");
  let cover: Buffer | null = null;
  if (file instanceof File && file.size > 0) {
    if (file.size > MAX_COVER_BYTES) return { ok: false, message: "The cover image must be 8 MB or smaller.", errors: { cover: "The image must be 8 MB or smaller." }, values };
    cover = Buffer.from(await file.arrayBuffer());
  }
  const r = await savePost(id, values, { cover, removeCover: form.get("removeCover") === "on", actorId: me.id });
  if (!r.ok) return { ok: false, message: r.errors.form ?? "Please fix the highlighted fields.", errors: r.errors, values };
  revalidatePath("/admin/content/blog");
  revalidatePath("/blog");
  revalidatePath(`/blog/${r.slug}`);
  if (!id) redirect(`/admin/content/blog/${r.id}?saved=1`);
  return { ok: true, message: "Post saved." };
}

export async function deletePostAction(form: FormData): Promise<void> {
  const me = await assertRole("editor");
  const id = parseId(str(form, "id"));
  if (id) await deletePost(id, me.id);
  revalidatePath("/admin/content/blog");
  revalidatePath("/blog");
  redirect("/admin/content/blog?deleted=1");
}

/** List: publish now / move to drafts. */
export async function setPostStatusAction(form: FormData): Promise<void> {
  const me = await assertRole("editor");
  const id = parseId(str(form, "id"));
  const status = str(form, "status") === "published" ? "published" : "draft";
  const p = id ? await setPostStatus(id, status, me.id) : null;
  revalidatePath("/admin/content/blog");
  revalidatePath("/blog");
  if (p) revalidatePath(`/blog/${p.slug}`);
}

export async function duplicatePostAction(form: FormData): Promise<void> {
  const me = await assertRole("editor");
  const id = parseId(str(form, "id"));
  const copy = id ? await duplicatePost(id, me.id) : null;
  revalidatePath("/admin/content/blog");
  redirect(copy ? `/admin/content/blog/${copy}` : "/admin/content/blog");
}

/** Editor toolbar: upload an image and get its address. */
export async function uploadPostImageAction(form: FormData): Promise<{ ok: true; url: string } | { ok: false; error: string }> {
  let me;
  try {
    me = await assertRole("editor");
  } catch {
    return { ok: false, error: "Not authorised." };
  }
  const file = form.get("image");
  if (!(file instanceof File) || file.size === 0) return { ok: false, error: "Choose an image." };
  if (file.size > MAX_COVER_BYTES) return { ok: false, error: "The image must be 8 MB or smaller." };
  return saveBodyImage(Buffer.from(await file.arrayBuffer()), me.id);
}

export async function saveCareerAction(_: FormState, form: FormData): Promise<FormState> {
  let me;
  try {
    me = await assertRole("editor");
  } catch {
    return { ok: false, message: "Not authorised." };
  }
  const id = parseId(str(form, "id"));
  const values = Object.fromEntries(["title", "location", "employmentType", "summary", "body", "status", "sortOrder"].map((k) => [k, str(form, k)]));
  const r = await saveCareer(id, values, me.id);
  if (!r.ok) return { ok: false, message: r.errors.form ?? "Please fix the highlighted fields.", errors: r.errors, values };
  revalidatePath("/admin/content/careers");
  revalidatePath("/careers");
  if (!id) redirect(`/admin/content/careers/${r.id}?saved=1`);
  return { ok: true, message: "Opening saved." };
}

export async function deleteCareerAction(form: FormData): Promise<void> {
  const me = await assertRole("editor");
  const id = parseId(str(form, "id"));
  if (id) await deleteCareer(id, me.id);
  revalidatePath("/admin/content/careers");
  revalidatePath("/careers");
  redirect("/admin/content/careers?deleted=1");
}
