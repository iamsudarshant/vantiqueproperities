import { readFile } from "node:fs/promises";
import type { RowDataPacket } from "@/lib/pg-compat";
import { getCurrentUser, hasRole } from "@/lib/auth";
import { execute, query } from "@/lib/db";
import { resolveProjectFile } from "@/lib/dd/paths";
import { hit } from "@/lib/rate-limit";
import { logRequestEvent } from "@/lib/security/request";

export const dynamic = "force-dynamic";

const TYPES: Record<string, string> = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif", ".pdf": "application/pdf",
};

/** Per-user file budget: an agent paging through documents stays far below it; a bulk download does not. */
const FILES_PER_MIN = 120;
const FILES_PER_HOUR = 1500;

/** One audit_log row per user and file per 30 minutes (a page of thumbnails would otherwise write dozens). */
declare global {
  var __vpDdFileAudit: Map<string, number> | undefined;
}
async function auditView(userId: number, fileId: number, relPath: string): Promise<void> {
  const seen = (globalThis.__vpDdFileAudit ??= new Map());
  const key = `${userId}:${fileId}`;
  const now = Date.now();
  if (now - (seen.get(key) ?? 0) < 30 * 60_000) return;
  seen.set(key, now);
  if (seen.size > 20_000) for (const [k, t] of seen) if (now - t > 30 * 60_000) seen.delete(k);
  await execute("INSERT INTO audit_log (actor_id, action, entity_type, entity_id, diff_json) VALUES (?, 'dd.file_view', 'source_file', ?, ?)", [
    userId, String(fileId), JSON.stringify({ file: relPath.split("/").pop()?.slice(0, 120) ?? null }),
  ]).catch(() => {}); // auditing must never break the viewer
}

/**
 * GET /api/admin/dd/files/:id - streams an original source file (Admin → Source files viewer). Signed-in agents and
 * above only; anything else is a 404 (admin URLs are not advertised). Only images and PDFs are served inline; other
 * types download as attachments. Paths come from source_files and are confined to the projects folder.
 * Rate-limited per user (429) and audited (`dd.file_view`, once per user and file per 30 min) plus an `export`
 * security event, so bulk harvesting of source documents is visible on /admin/security.
 */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user || !hasRole(user, "agent")) return new Response("Not found", { status: 404 });
  const perMin = hit(`dd-file:${user.id}`, FILES_PER_MIN, 60_000);
  const perHour = perMin.ok ? hit(`dd-file-h:${user.id}`, FILES_PER_HOUR, 3600_000) : perMin;
  if (!perMin.ok || !perHour.ok) {
    await logRequestEvent({ category: "rate_limit", severity: "medium", event: "rate_limit.dd_file", userId: user.id, route: "/api/admin/dd/files" });
    return new Response("Too many requests", { status: 429, headers: { "Retry-After": String(perHour.retryAfterS || perMin.retryAfterS), "Cache-Control": "no-store" } });
  }
  const id = Number((await ctx.params).id);
  if (!Number.isInteger(id) || id <= 0) return new Response("Not found", { status: 404 });
  const [f] = await query<RowDataPacket>("SELECT rel_path, ext FROM source_files WHERE id = ? AND status <> 'missing'", [id]);
  if (!f) return new Response("Not found", { status: 404 });
  let buf: Buffer;
  try {
    buf = await readFile(resolveProjectFile(f.rel_path));
  } catch {
    return new Response("Not found", { status: 404 });
  }
  await auditView(user.id, id, String(f.rel_path));
  await logRequestEvent({ category: "export", severity: "info", event: "export.dd_file", userId: user.id, route: `/api/admin/dd/files/${id}` });
  const type = TYPES[String(f.ext).toLowerCase()];
  const name = String(f.rel_path).split("/").pop()!.replace(/[^\w.() -]/g, "_");
  return new Response(new Uint8Array(buf), {
    headers: {
      "Content-Type": type ?? "application/octet-stream",
      "Content-Disposition": `${type ? "inline" : "attachment"}; filename="${name}"`,
      "Cache-Control": "private, max-age=300",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
