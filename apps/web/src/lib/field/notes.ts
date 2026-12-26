import "server-only";
import { writeAudit } from "../audit";
import { execute, query } from "../db";

/**
 * Staff notes on a project (owner request 2026-12-16): any signed-in staff member adds one, only signed-in staff see
 * them, only an admin deletes one (soft delete, audited). Never selected by any public loader.
 */
export const NOTE_MAX = 2000;
export type ProjectNote = { id: number; body: string; author: string | null; createdAt: string };

/** Trimmed note text or an error message. Pure (exported for tests). */
export function checkNote(raw: unknown): { ok: true; body: string } | { ok: false; error: string } {
  const body = String(raw ?? "").replace(/\r\n/g, "\n").replace(/[ \t]+\n/g, "\n").trim();
  if (!body) return { ok: false, error: "Write a note first." };
  if (body.length > NOTE_MAX) return { ok: false, error: `Notes can be at most ${NOTE_MAX.toLocaleString("en-IN")} characters.` };
  return { ok: true, body };
}

export async function listNotes(projectId: number): Promise<ProjectNote[]> {
  const rows = await query<{ id: number; body: string; author: string | null; created_at: string }>(
    `SELECT n.id, n.body, COALESCE(u.full_name, u.email, u.phone) author, DATE_FORMAT(n.created_at, '%Y-%m-%dT%H:%i:%sZ') created_at
       FROM project_notes n LEFT JOIN users u ON u.id = n.created_by
      WHERE n.project_id = ? AND n.deleted_at IS NULL ORDER BY n.created_at DESC, n.id DESC LIMIT 200`,
    [projectId],
  );
  return rows.map((r) => ({ id: Number(r.id), body: r.body, author: r.author, createdAt: r.created_at }));
}

export async function addNote(projectId: number, body: string, userId: number): Promise<number> {
  const [p] = await query<{ id: number }>("SELECT id FROM projects WHERE id = ?", [projectId]);
  if (!p) throw new Error("Unknown project.");
  const r = await execute("INSERT INTO project_notes (project_id, body, created_by) VALUES (?, ?, ?)", [projectId, body, userId]);
  await writeAudit(null, userId, "project.note_add", "project", projectId, { after: { noteId: r.insertId, length: body.length } });
  return r.insertId;
}

/** Admin only (checked by the caller). The text is kept for the audit trail. */
export async function deleteNote(projectId: number, noteId: number, adminId: number): Promise<void> {
  const r = await execute(
    "UPDATE project_notes SET deleted_at = UTC_TIMESTAMP(), deleted_by = ? WHERE id = ? AND project_id = ? AND deleted_at IS NULL",
    [adminId, noteId, projectId],
  );
  if (r.affectedRows !== 1) throw new Error("This note was already deleted.");
  await writeAudit(null, adminId, "project.note_delete", "project", projectId, { before: { noteId } });
}
