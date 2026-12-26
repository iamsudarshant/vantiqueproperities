import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";

export const dynamic = "force-dynamic";

/**
 * Serves local uploads that the static file server does not know about. `next start` snapshots public/ once at
 * startup, so files uploaded afterwards (staff photos, videos, documents) would 404 until a restart. In `next dev`
 * and for files present at startup, public/uploads is served directly and this route is not reached.
 * Range requests are supported so videos can seek. Security headers for /uploads come from next.config.ts.
 */
const TYPES: Record<string, string> = {
  ".webp": "image/webp", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".pdf": "application/pdf",
  ".mp4": "video/mp4", ".webm": "video/webm", ".svg": "image/svg+xml",
};

export async function GET(req: Request, { params }: { params: Promise<{ key: string[] }> }) {
  const parts = (await params).key;
  if (!parts.length || parts.some((p) => !/^[a-z0-9_.-]+$/i.test(p) || p === "." || p === "..")) return new Response("Not found", { status: 404 });
  const root = path.join(/*turbopackIgnore: true*/ process.cwd(), "public", "uploads");
  const file = path.join(root, ...parts);
  if (!file.startsWith(root + path.sep)) return new Response("Not found", { status: 404 });
  const ext = path.extname(file).toLowerCase();
  const type = TYPES[ext];
  if (!type || ext === ".svg") return new Response("Not found", { status: 404 }); // SVG uploads are never served
  const st = await stat(file).catch(() => null);
  if (!st?.isFile()) return new Response("Not found", { status: 404 });
  const base = {
    "Content-Type": type, "Accept-Ranges": "bytes", "Cache-Control": "public, max-age=31536000, immutable",
    "X-Content-Type-Options": "nosniff", "Last-Modified": st.mtime.toUTCString(),
  };
  const range = req.headers.get("range")?.match(/^bytes=(\d*)-(\d*)$/);
  if (range && (range[1] || range[2])) {
    let start = range[1] ? Number(range[1]) : st.size - Number(range[2]);
    let end = range[1] && range[2] ? Number(range[2]) : st.size - 1;
    start = Math.max(0, start);
    end = Math.min(st.size - 1, end);
    if (start > end || start >= st.size) return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${st.size}` } });
    const body = Readable.toWeb(createReadStream(file, { start, end })) as ReadableStream;
    return new Response(body, { status: 206, headers: { ...base, "Content-Length": String(end - start + 1), "Content-Range": `bytes ${start}-${end}/${st.size}` } });
  }
  const body = Readable.toWeb(createReadStream(file)) as ReadableStream;
  return new Response(body, { headers: { ...base, "Content-Length": String(st.size) } });
}
