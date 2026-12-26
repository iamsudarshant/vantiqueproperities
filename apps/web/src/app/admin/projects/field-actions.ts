"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { assertRole } from "@/lib/authz";
import { addContact, deleteContact, updateContact } from "@/lib/field/contacts";
import { contactFromForm } from "@/lib/field/contacts-schema";
import { deleteMedia, moveMedia, retryVideo, setCover, updateMediaMeta } from "@/lib/field/media-store";
import { createManualProject, newProjectFromForm } from "@/lib/field/new-project";
import { parseDay, setPossession } from "@/lib/field/possession";
import { addNote, checkNote, deleteNote } from "@/lib/field/notes";

/**
 * Field editing by staff (owner decision 2026-12-16): agents, editors and admins. Contacts are staff-only data.
 * Every change is audited (lib/audit redacts phone and email values).
 */
export type FieldState = { ok?: boolean; message?: string; at?: number };

const idSchema = z.coerce.number().int().positive();

async function act(form: FormData, fn: (projectId: number, userId: number) => Promise<unknown>, okMsg: string): Promise<FieldState> {
  try {
    const user = await assertRole("agent");
    const projectId = idSchema.parse(form.get("projectId"));
    await fn(projectId, user.id);
    revalidatePath(`/admin/projects/${projectId}`);
    return { ok: true, message: okMsg, at: Date.now() };
  } catch (e) {
    const msg = e instanceof z.ZodError ? "Unknown project or item." : e instanceof Error ? e.message : "Failed.";
    return { ok: false, message: msg, at: Date.now() };
  }
}

function contactOrThrow(form: FormData) {
  const r = contactFromForm(form);
  if (!r.success) throw new Error(r.error.issues[0]?.message ?? "Check the contact details.");
  return r.data;
}

/* ---------- Site contacts ---------- */
export async function addContactAction(_: FieldState, form: FormData): Promise<FieldState> {
  return act(form, (pid, uid) => addContact(pid, contactOrThrow(form), uid), "Contact added.");
}

export async function updateContactAction(_: FieldState, form: FormData): Promise<FieldState> {
  return act(form, (pid, uid) => updateContact(pid, idSchema.parse(form.get("contactId")), contactOrThrow(form), uid), "Contact saved.");
}

export async function deleteContactAction(_: FieldState, form: FormData): Promise<FieldState> {
  return act(form, (pid, uid) => deleteContact(pid, idSchema.parse(form.get("contactId")), uid), "Contact deleted.");
}

/* ---------- Photos, videos and documents ---------- */
export async function mediaMetaAction(_: FieldState, form: FormData): Promise<FieldState> {
  return act(form, (pid, uid) => updateMediaMeta(pid, idSchema.parse(form.get("mediaId")), String(form.get("title") ?? ""), String(form.get("role") ?? ""), uid), "Saved.");
}

export async function mediaDeleteAction(_: FieldState, form: FormData): Promise<FieldState> {
  return act(form, (pid, uid) => deleteMedia(pid, idSchema.parse(form.get("mediaId")), uid), "Deleted.");
}

export async function mediaCoverAction(_: FieldState, form: FormData): Promise<FieldState> {
  return act(form, (pid, uid) => setCover(pid, idSchema.parse(form.get("mediaId")), uid), "Cover photo set.");
}

export async function mediaMoveAction(_: FieldState, form: FormData): Promise<FieldState> {
  return act(form, (pid, uid) => moveMedia(pid, idSchema.parse(form.get("mediaId")), form.get("dir") === "up" ? -1 : 1, uid), "Moved.");
}

export async function videoRetryAction(_: FieldState, form: FormData): Promise<FieldState> {
  return act(form, (pid, uid) => retryVideo(pid, idSchema.parse(form.get("mediaId")), uid), "Compression restarted.");
}

/* ---------- New project for a developer / builder (draft) ---------- */
export async function createProjectAction(_: FieldState, form: FormData): Promise<FieldState> {
  let id: number;
  try {
    const user = await assertRole("agent");
    const r = newProjectFromForm(form);
    if (!r.success) return { ok: false, message: r.error.issues[0]?.message ?? "Check the form.", at: Date.now() };
    id = await createManualProject(r.data, user.id);
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : "Failed.", at: Date.now() };
  }
  revalidatePath("/admin/projects");
  redirect(`/admin/projects/${id}?created=1#location`);
}

/* ---------- Possession dates (staff only) ---------- */
export async function possessionAction(_: FieldState, form: FormData): Promise<FieldState> {
  return act(form, (pid, uid) => setPossession(pid, parseDay(form.get("possessionDate"), "Possession date"), parseDay(form.get("softPossessionDate"), "Soft possession date"), uid), "Possession dates saved.");
}

/* ---------- Staff notes (any staff adds; admin deletes) ---------- */
export async function addNoteAction(_: FieldState, form: FormData): Promise<FieldState> {
  return act(form, async (pid, uid) => {
    const r = checkNote(form.get("body"));
    if (!r.ok) throw new Error(r.error);
    await addNote(pid, r.body, uid);
    revalidatePath("/projects/[slug]", "page");
  }, "Note added.");
}

export async function deleteNoteAction(_: FieldState, form: FormData): Promise<FieldState> {
  try {
    const admin = await assertRole("admin");
    const projectId = idSchema.parse(form.get("projectId"));
    await deleteNote(projectId, idSchema.parse(form.get("noteId")), admin.id);
    revalidatePath(`/admin/projects/${projectId}`);
    revalidatePath("/projects/[slug]", "page");
    return { ok: true, message: "Note deleted.", at: Date.now() };
  } catch (e) {
    return { ok: false, message: e instanceof z.ZodError ? "Unknown note." : e instanceof Error ? e.message : "Failed.", at: Date.now() };
  }
}
