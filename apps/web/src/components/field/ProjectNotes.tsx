"use client";

import { useActionState, useRef, useEffect } from "react";
import { FormMessage } from "@/components/admin/Field";
import { SubmitButton } from "@/components/admin/FormControls";
import { LockSimple, NotePencil, Trash } from "@/components/icons";
import { inputCls, labelCls } from "@/components/ui";
import { addNoteAction, deleteNoteAction } from "@/app/admin/projects/field-actions";
import type { ProjectNote } from "@/lib/field/notes";

const when = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString("en-IN", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" });
};

function DeleteNote({ projectId, noteId }: { projectId: number; noteId: number }) {
  const [s, action] = useActionState(deleteNoteAction, {});
  return (
    <form action={action} className="flex items-center gap-2">
      <input type="hidden" name="projectId" value={projectId} />
      <input type="hidden" name="noteId" value={noteId} />
      <SubmitButton variant="danger" size="sm" pendingLabel="Deleting…" confirm="Delete this note? Staff will no longer see it." icon={<Trash size={16} aria-hidden />}>
        Delete<span className="sr-only"> note</span>
      </SubmitButton>
      {s.ok === false && <FormMessage ok={false} message={s.message} />}
    </form>
  );
}

/** Staff notes on a project: visible to signed-in staff only; anyone signed in adds one; admins delete. */
export function ProjectNotes({ projectId, notes, canDelete, idPrefix = "note" }: { projectId: number; notes: ProjectNote[]; canDelete: boolean; idPrefix?: string }) {
  const [s, action] = useActionState(addNoteAction, {});
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (s.ok && box.current) box.current.value = "";
  }, [s]);
  return (
    <div className="space-y-4" data-project-notes>
      <p className="flex items-center gap-1.5 text-sm text-ink-2">
        <LockSimple size={16} aria-hidden /> Staff only. Visitors never see notes.{canDelete ? "" : " Only an admin can delete a note."}
      </p>
      <form action={action} className="space-y-2">
        <input type="hidden" name="projectId" value={projectId} />
        <label htmlFor={`${idPrefix}-body`} className={labelCls}>Add a note</label>
        <textarea ref={box} id={`${idPrefix}-body`} name="body" rows={3} maxLength={2000} required className={inputCls}
          placeholder="e.g. Builder offering 2% discount till 31 Jan; sample flat ready in Tower B." />
        <div className="flex flex-wrap items-center gap-3">
          <SubmitButton pendingLabel="Saving…" icon={<NotePencil size={16} aria-hidden />}>Add note</SubmitButton>
          <FormMessage ok={s.ok} message={s.message} />
        </div>
      </form>
      {notes.length === 0 ? (
        <p className="text-sm text-ink-3">No notes yet.</p>
      ) : (
        <ul className="divide-y divide-line rounded-md border border-line">
          {notes.map((n) => (
            <li key={n.id} className="space-y-1 p-3" data-note={n.id}>
              <p className="whitespace-pre-line break-words text-sm text-ink">{n.body}</p>
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-3">
                <span>{n.author ?? "Former staff"} · {when(n.createdAt)}</span>
                {canDelete && <DeleteNote projectId={projectId} noteId={n.id} />}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
