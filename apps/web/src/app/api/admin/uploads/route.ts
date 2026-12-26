import { revalidatePath } from "next/cache";
import { getCurrentUser, hasRole, type SessionUser } from "@/lib/auth";
import { RIGHTS, type Rights } from "@/lib/media";
import { appendChunk, completeUpload, startUpload } from "@/lib/field/media-store";
import { UPLOAD_CHUNK_BYTES } from "@/lib/field/media-types";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * Staff media uploads in chunks (lib/field/media-store). Agents and above; anything else gets a 404.
 *   POST ?op=start            JSON {projectId, role, title, rights, rightsHolder, attribution, evidenceUrl, fileName, size} → {id, chunkBytes}
 *   PUT  ?id=…&offset=N       raw bytes of one chunk (≤ 8 MB, under the proxy's body buffer) → {received}; 409 + {received} to resume
 *   POST ?op=complete&id=…    → {mediaId, kind, status, bytes, originalBytes}
 * Route handlers have no built-in CSRF check (server actions do), so the request must come from our own pages.
 */

function sameOrigin(req: Request): boolean {
  const site = req.headers.get("sec-fetch-site");
  if (site && site !== "same-origin") return false;
  const origin = req.headers.get("origin");
  if (!origin) return !!site; // browsers send one of the two on fetch/XHR POST and PUT
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

async function staff(req: Request): Promise<SessionUser | Response> {
  const user = await getCurrentUser();
  if (!user || !hasRole(user, "agent")) return new Response("Not found", { status: 404 });
  if (!sameOrigin(req)) return Response.json({ error: "Cross-site upload refused." }, { status: 403 });
  return user;
}

const fail = (e: unknown, status = 400) => Response.json({ error: e instanceof Error ? e.message : "Upload failed." }, { status });

export async function POST(req: Request) {
  const user = await staff(req);
  if (user instanceof Response) return user;
  const url = new URL(req.url);
  const op = url.searchParams.get("op");
  try {
    if (op === "start") {
      const b = (await req.json()) as Record<string, unknown>;
      const str = (k: string) => String(b[k] ?? "").trim();
      const rights = str("rights") as Rights;
      if (!(RIGHTS as readonly string[]).includes(rights)) throw new Error("Choose the display rights.");
      const { id } = await startUpload(
        {
          projectId: Number(b.projectId), role: str("role"), title: str("title"), rights,
          rightsHolder: str("rightsHolder").slice(0, 300), attribution: str("attribution").slice(0, 500), evidenceUrl: str("evidenceUrl").slice(0, 1000),
        },
        { name: str("fileName"), size: Number(b.size) },
        user.id,
      );
      return Response.json({ id, chunkBytes: UPLOAD_CHUNK_BYTES });
    }
    if (op === "complete") {
      const r = await completeUpload(url.searchParams.get("id") ?? "", user.id);
      const projectId = Number(url.searchParams.get("projectId"));
      if (Number.isInteger(projectId)) revalidatePath(`/admin/projects/${projectId}`);
      return Response.json(r);
    }
    return fail(new Error("Unknown operation."));
  } catch (e) {
    return fail(e);
  }
}

export async function PUT(req: Request) {
  const user = await staff(req);
  if (user instanceof Response) return user;
  const url = new URL(req.url);
  const offset = Number(url.searchParams.get("offset"));
  if (!Number.isSafeInteger(offset) || offset < 0) return fail(new Error("Bad offset."));
  try {
    const buf = Buffer.from(await req.arrayBuffer());
    if (buf.length === 0 || buf.length > UPLOAD_CHUNK_BYTES) return fail(new Error("Chunks must be 1 byte to 8 MB."));
    const r = await appendChunk(url.searchParams.get("id") ?? "", offset, buf, user.id);
    return Response.json({ received: r.received }, { status: r.conflict ? 409 : 200 });
  } catch (e) {
    return fail(e);
  }
}
