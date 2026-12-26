import { revalidatePath } from "next/cache";
import { RIGHTS, type Rights } from "@/lib/media";
import { appendChunk, completeUpload, startUpload } from "@/lib/field/media-store";
import { UPLOAD_CHUNK_BYTES } from "@/lib/field/media-types";
import { json, preflight, withOfflineUser } from "@/lib/offline/auth";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * Offline app media uploads: the same chunked protocol and processing as /api/admin/uploads (photos compressed to
 * WebP without location data, videos compressed in the background), authenticated by the device token.
 *   POST ?op=start            JSON {projectId, role, title, rights, rightsHolder, attribution, evidenceUrl, fileName, size} → {id, chunkBytes}
 *   PUT  ?id=…&offset=N       raw bytes (≤ 8 MB) → {received}; 409 + {received} to resume
 *   POST ?op=complete&id=…&projectId=…  → {mediaId, kind, status, bytes, originalBytes}
 */
/** 404 for an unknown or expired upload session (the app then starts the upload again), 400 for anything else. */
const bad = (req: Request, e: unknown) => {
  const msg = e instanceof Error ? e.message : "Upload failed.";
  return json(req, { error: msg }, /^(Unknown upload\.|This upload has expired)/.test(msg) ? 404 : 400);
};

export function POST(req: Request) {
  return withOfflineUser(req, async (u) => {
    const url = new URL(req.url);
    const op = url.searchParams.get("op");
    try {
      if (op === "start") {
        const b = (await req.json()) as Record<string, unknown>;
        const str = (k: string) => String(b[k] ?? "").trim();
        const rights = (str("rights") || "owned") as Rights;
        if (!(RIGHTS as readonly string[]).includes(rights)) throw new Error("Choose the display rights.");
        const { id } = await startUpload(
          {
            projectId: Number(b.projectId), role: str("role"), title: str("title"), rights,
            rightsHolder: str("rightsHolder").slice(0, 300), attribution: str("attribution").slice(0, 500), evidenceUrl: str("evidenceUrl").slice(0, 1000),
          },
          { name: str("fileName"), size: Number(b.size) },
          u.id,
        );
        return json(req, { id, chunkBytes: UPLOAD_CHUNK_BYTES });
      }
      if (op === "complete") {
        const r = await completeUpload(url.searchParams.get("id") ?? "", u.id);
        const projectId = Number(url.searchParams.get("projectId"));
        if (Number.isInteger(projectId)) revalidatePath(`/admin/projects/${projectId}`);
        return json(req, r);
      }
      return bad(req, new Error("Unknown operation."));
    } catch (e) {
      return bad(req, e);
    }
  });
}

export function PUT(req: Request) {
  return withOfflineUser(req, async (u) => {
    const url = new URL(req.url);
    const offset = Number(url.searchParams.get("offset"));
    if (!Number.isSafeInteger(offset) || offset < 0) return bad(req, new Error("Bad offset."));
    try {
      const buf = Buffer.from(await req.arrayBuffer());
      if (buf.length === 0 || buf.length > UPLOAD_CHUNK_BYTES) return bad(req, new Error("Chunks must be 1 byte to 8 MB."));
      const r = await appendChunk(url.searchParams.get("id") ?? "", offset, buf, u.id);
      return json(req, { received: r.received }, r.conflict ? 409 : 200);
    } catch (e) {
      return bad(req, e);
    }
  });
}
export const OPTIONS = preflight;
