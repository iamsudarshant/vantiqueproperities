import "server-only";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import { appendFile, mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { ResultSetHeader, RowDataPacket } from "@/lib/pg-compat";
import { pool, query } from "@/lib/db";
import { writeAudit } from "@/lib/audit";
import { PUBLIC_RIGHTS, type Rights } from "@/lib/media";
import { deleteFile, publicUrl, putFile } from "@/lib/storage";
import { assetTypeFor, INTERNAL_DOC_ROLES, isDocRole, isMediaRole, isVideoRole, MAX_UPLOAD_BYTES, sniffUpload, type SniffedFile } from "./media-types";

/**
 * Staff media uploads (owner request 2026-12-16): photos, videos and documents, uploaded in chunks (each under the
 * proxy's 10 MB body buffer, resumable on flaky mobile data) and compressed on the server:
 *  - photos: auto-rotated, resized to ≤ 2560 px (documents ≤ 3200 px), metadata (incl. GPS) stripped, WebP;
 *  - videos: H.264/AAC MP4 at CRF 24, ≤ 1080p, ≤ 30 fps, fast-start, metadata stripped, plus a poster frame.
 *    Compression runs in a background queue (one ffmpeg at a time); the row is 'processing' until it finishes.
 *  - PDFs: stored as uploaded.
 * Raw uploads and videos awaiting compression live under var/ (never public).
 */

const ROOT = () => path.join(/*turbopackIgnore: true*/ process.cwd(), "var");
const INCOMING = () => path.join(ROOT(), "upload-sessions");
const VIDEO_QUEUE_DIR = () => path.join(ROOT(), "video-incoming");
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const ID_RE = /^[a-f0-9]{32}$/;

export type UploadMeta = {
  projectId: number;
  role: string;
  title: string;
  rights: Rights;
  rightsHolder: string;
  attribution: string;
  evidenceUrl: string;
};

type Session = UploadMeta & { userId: number; size: number; fileName: string; createdAt: number };

function checkMeta(m: UploadMeta) {
  if (!Number.isInteger(m.projectId) || m.projectId <= 0) throw new Error("Unknown project.");
  if (!isMediaRole(m.role)) throw new Error("Choose what this file is (photo, video or document type).");
  if (m.title.length > 200) throw new Error("Title is too long (200 characters max).");
  if (PUBLIC_RIGHTS.has(m.rights) && !["owned", "public_domain"].includes(m.rights) && m.evidenceUrl.trim().length < 5) {
    throw new Error("Public media needs permission or licence evidence (URL or document reference). Choose “Our own” for photos you took.");
  }
}

const sessionPaths = (id: string) => ({ part: path.join(INCOMING(), `${id}.part`), json: path.join(INCOMING(), `${id}.json`) });

async function readSession(id: string, userId: number): Promise<Session> {
  if (!ID_RE.test(id)) throw new Error("Unknown upload.");
  try {
    const s = JSON.parse(await readFile(sessionPaths(id).json, "utf8")) as Session;
    if (s.userId !== userId) throw new Error("Unknown upload.");
    return s;
  } catch {
    throw new Error("This upload has expired. Start it again.");
  }
}

async function partSize(id: string): Promise<number> {
  try {
    return (await stat(sessionPaths(id).part)).size;
  } catch {
    return 0;
  }
}

/** Removes upload sessions older than a day (abandoned uploads). */
async function sweepSessions(): Promise<void> {
  const dir = INCOMING();
  const names = await readdir(dir).catch(() => [] as string[]);
  const now = Date.now();
  await Promise.all(names.map(async (n) => {
    const f = path.join(dir, n);
    const s = await stat(f).catch(() => null);
    if (s && now - s.mtimeMs > SESSION_TTL_MS) await rm(f, { force: true });
  }));
}

/** Starts a chunked upload. The type is checked from the file's bytes when the upload completes. */
export async function startUpload(meta: UploadMeta, file: { name: string; size: number }, userId: number): Promise<{ id: string }> {
  checkMeta(meta);
  if (!Number.isInteger(file.size) || file.size <= 0) throw new Error("The file is empty.");
  if (file.size > MAX_UPLOAD_BYTES.video) throw new Error("Files must be 1 GB or smaller.");
  const [p] = await query<{ id: number }>("SELECT id FROM projects WHERE id = ?", [meta.projectId]);
  if (!p) throw new Error("Unknown project.");
  await mkdir(INCOMING(), { recursive: true });
  void sweepSessions();
  const id = randomBytes(16).toString("hex");
  const s: Session = { ...meta, userId, size: file.size, fileName: file.name.slice(0, 200), createdAt: Date.now() };
  await writeFile(sessionPaths(id).json, JSON.stringify(s));
  return { id };
}

/**
 * Appends one chunk at `offset`. A chunk at the wrong offset (a retry after a dropped connection) is refused with the
 * bytes already received, so the client resumes from there.
 */
export async function appendChunk(id: string, offset: number, chunk: Buffer, userId: number): Promise<{ received: number; conflict?: boolean }> {
  const s = await readSession(id, userId);
  const have = await partSize(id);
  if (offset !== have) return { received: have, conflict: true };
  if (have + chunk.length > s.size) throw new Error("More data than the file size.");
  await appendFile(sessionPaths(id).part, chunk);
  return { received: have + chunk.length };
}

export type UploadResult = { mediaId: number; kind: SniffedFile["kind"]; status: "ready" | "processing"; duplicate?: boolean; bytes: number; originalBytes: number };

async function sha256File(file: string): Promise<string> {
  const h = createHash("sha256");
  for await (const c of createReadStream(file)) h.update(c as Buffer);
  return h.digest("hex");
}

async function head(file: string, n = 64): Promise<Uint8Array> {
  const fh = await open(file, "r");
  try {
    const buf = Buffer.alloc(n);
    const { bytesRead } = await fh.read(buf, 0, n, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await fh.close();
  }
}

/** Photos: rotate by EXIF, cap the size, strip metadata (GPS), WebP. Documents keep more pixels and quality for legibility. */
export async function compressImage(input: Buffer, doc: boolean): Promise<{ buf: Buffer; width: number; height: number }> {
  const sharp = (await import("sharp")).default;
  const max = doc ? 3200 : 2560;
  try {
    const { data, info } = await sharp(input, { failOn: "error", limitInputPixels: 120_000_000 })
      .rotate()
      .resize({ width: max, height: max, fit: "inside", withoutEnlargement: true })
      .webp({ quality: doc ? 90 : 82, effort: 5, smartSubsample: true })
      .toBuffer({ resolveWithObject: true });
    return { buf: data, width: info.width, height: info.height };
  } catch {
    throw new Error("This image could not be read. iPhone HEIC photos: set Camera → Formats → Most Compatible, or upload a JPEG.");
  }
}

/** First public photo of a project becomes its cover when it has none. */
async function setPrimaryIfNone(projectId: number) {
  const rows = await query<{ id: number; is_primary: number }>(
    `SELECT m.id, m.is_primary FROM media_assets m JOIN project_media pm ON pm.media_id = m.id
      WHERE pm.project_id = ? AND m.kind = 'image' AND m.is_public = 1 ORDER BY m.is_primary DESC, pm.sort, m.id`,
    [projectId],
  );
  if (rows.length && !Number(rows[0].is_primary)) await pool().query("UPDATE media_assets SET is_primary = 1 WHERE id = ?", [rows[0].id]);
}

/** Finishes an upload: checks the bytes, compresses photos, queues videos, stores and links the file. */
export async function completeUpload(id: string, userId: number): Promise<UploadResult> {
  const s = await readSession(id, userId);
  const { part, json } = sessionPaths(id);
  const size = await partSize(id);
  if (size !== s.size) throw new Error(`The upload is incomplete (${size} of ${s.size} bytes). Retry to resume it.`);
  const type = sniffUpload(await head(part));
  try {
    if (!type) throw new Error("Only photos (JPEG, PNG, WebP), videos (MP4, MOV, WebM, 3GP) and PDF documents are accepted.");
    const doc = isDocRole(s.role);
    if (type.kind === "video" && !isVideoRole(s.role)) throw new Error("This is a video: choose a video type.");
    if (type.kind !== "video" && isVideoRole(s.role)) throw new Error("This file is not a video. Choose a photo or document type.");
    if (type.kind === "pdf" && !doc) throw new Error("PDFs are documents: choose a document type (floor plan, brochure…).");
    if (size > MAX_UPLOAD_BYTES[type.kind]) throw new Error(`This ${type.kind === "pdf" ? "PDF" : type.kind} is too large.`);
    const sha = await sha256File(part);
    const [dup] = await query<{ id: number; kind: string; processing_status: string; bytes: number | null }>(
      "SELECT id, kind, processing_status, bytes FROM media_assets WHERE sha256 = ?", [sha],
    );
    if (dup) {
      await link(s, Number(dup.id), userId);
      return { mediaId: Number(dup.id), kind: type.kind, status: dup.processing_status === "processing" ? "processing" : "ready", duplicate: true, bytes: Number(dup.bytes ?? 0), originalBytes: size };
    }
    const baseKey = `projects/${s.projectId}/${sha.slice(0, 16)}`;
    // media_assets.kind is the file family the public page renders: 'brochure_pdf' = any PDF document (its `role` says
    // which), 'floor_plan' = a plan drawing as an image, 'image' = a photo or other picture.
    const kind = type.kind === "video" ? "video" : type.kind === "pdf" ? "brochure_pdf" : ["floor_plan", "unit_layout", "master_plan"].includes(s.role) ? "floor_plan" : "image";
    if (type.kind === "video") {
      await mkdir(VIDEO_QUEUE_DIR(), { recursive: true });
      const incoming = `${sha.slice(0, 24)}.${type.ext}`;
      await rename(part, path.join(VIDEO_QUEUE_DIR(), incoming));
      const mediaId = await insertAsset(s, userId, {
        kind, storageKey: null, mime: type.mime, width: null, height: null, bytes: null, originalBytes: size, sha, status: "processing", incoming,
      });
      enqueueVideo(mediaId);
      return { mediaId, kind: "video", status: "processing", bytes: 0, originalBytes: size };
    }
    const raw = await readFile(part);
    let body: Buffer = raw, mime = type.mime, ext = type.ext, width: number | null = null, height: number | null = null;
    if (type.kind === "image") {
      const c = await compressImage(raw, doc);
      body = c.buf; mime = "image/webp"; ext = "webp"; width = c.width; height = c.height;
    }
    const key = `${baseKey}.${ext}`;
    await putFile(key, body, mime);
    const mediaId = await insertAsset(s, userId, { kind, storageKey: key, mime, width, height, bytes: body.length, originalBytes: size, sha, status: "ready", incoming: null });
    if (type.kind === "image" && !doc) await setPrimaryIfNone(s.projectId);
    return { mediaId, kind: type.kind, status: "ready", bytes: body.length, originalBytes: size };
  } finally {
    await rm(part, { force: true });
    await rm(json, { force: true });
  }
}

type AssetRow = {
  kind: string; storageKey: string | null; mime: string; width: number | null; height: number | null; bytes: number | null;
  originalBytes: number; sha: string; status: "ready" | "processing"; incoming: string | null;
};

async function insertAsset(s: Session, userId: number, a: AssetRow): Promise<number> {
  const conn = await pool().getConnection();
  try {
    await conn.beginTransaction();
    const pub = PUBLIC_RIGHTS.has(s.rights) && !INTERNAL_DOC_ROLES.has(s.role);
    const [res] = await conn.query<ResultSetHeader>(
      `INSERT INTO media_assets (kind, processing_status, asset_type, storage_key, incoming_key, mime, width, height, bytes, original_bytes, sha256,
                                 rights, rights_holder, permission_evidence_url, attribution, uploaded_by, source_name,
                                 display_approved, review_status, reviewed_by, reviewed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Staff upload', ?, ?, ?, ${pub ? "UTC_TIMESTAMP()" : "NULL"})`,
      [a.kind, a.status, assetTypeFor(s.role), a.storageKey, a.incoming, a.mime, a.width, a.height, a.bytes, a.originalBytes, a.sha,
        // Internal documents (price sheets, legal papers…) are never public, whatever rights were chosen.
        INTERNAL_DOC_ROLES.has(s.role) ? "link_only" : s.rights,
        s.rightsHolder || (s.rights === "owned" ? "Vantique Properties" : null), s.evidenceUrl || null, s.attribution || (s.rights === "owned" ? "Vantique Properties" : null), userId,
        pub ? 1 : 0, pub ? "approved" : "pending", pub ? userId : null],
    );
    const mediaId = res.insertId;
    await conn.query(
      `INSERT INTO project_media (project_id, media_id, role, title, sort, added_by, added_at)
       SELECT ?, ?, ?, ?, COALESCE(MAX(sort), 0) + 1, ?, UTC_TIMESTAMP() FROM project_media WHERE project_id = ?`,
      [s.projectId, mediaId, s.role, s.title.trim() || null, userId, s.projectId],
    );
    await writeAudit(conn, userId, "media.upload", "project", s.projectId, { after: { mediaId, role: s.role, title: s.title, rights: s.rights, bytes: a.bytes, originalBytes: a.originalBytes } });
    await conn.commit();
    return mediaId;
  } catch (e) {
    await conn.rollback().catch(() => {});
    throw e;
  } finally {
    conn.release();
  }
}

/** Same file uploaded again: link the existing asset to this project (if it is not already). */
async function link(s: Session, mediaId: number, userId: number) {
  await pool().query(
    `INSERT IGNORE INTO project_media (project_id, media_id, role, title, sort, added_by, added_at)
     SELECT ?, ?, ?, ?, COALESCE(MAX(sort), 0) + 1, ?, UTC_TIMESTAMP() FROM project_media WHERE project_id = ?`,
    [s.projectId, mediaId, s.role, s.title.trim() || null, userId, s.projectId],
  );
  await writeAudit(null, userId, "media.link_existing", "project", s.projectId, { after: { mediaId, role: s.role } });
}

/* ---------- Video compression queue ---------- */

type Queue = { chain: Promise<void>; queued: Set<number> };
const g = globalThis as unknown as { __vpVideoQueue?: Queue };
const queue = (): Queue => (g.__vpVideoQueue ??= { chain: Promise.resolve(), queued: new Set() });

export function enqueueVideo(mediaId: number): void {
  const q = queue();
  if (q.queued.has(mediaId)) return;
  q.queued.add(mediaId);
  q.chain = q.chain.then(() => processVideo(mediaId)).catch(() => {}).finally(() => { q.queued.delete(mediaId); });
}

/** Videos left 'processing' by a server restart are queued again (called when a project's media is listed). */
export async function resumeVideos(projectId: number): Promise<void> {
  const rows = await query<{ id: number }>(
    `SELECT m.id FROM media_assets m JOIN project_media pm ON pm.media_id = m.id
      WHERE pm.project_id = ? AND m.kind = 'video' AND m.processing_status = 'processing'`, [projectId],
  );
  for (const r of rows) enqueueVideo(Number(r.id));
}

const ffmpegBin = () => process.env.FFMPEG_PATH || "ffmpeg";
const ffprobeBin = () => process.env.FFPROBE_PATH || (process.env.FFMPEG_PATH ? process.env.FFMPEG_PATH.replace(/ffmpeg(\.exe)?$/i, "ffprobe$1") : "ffprobe");

function run(bin: string, args: string[], timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const p = spawn(bin, args, { windowsHide: true });
    let out = "", err = "";
    p.stdout.on("data", (d) => { out += d; });
    p.stderr.on("data", (d) => { err = (err + d).slice(-4000); });
    const t = setTimeout(() => p.kill("SIGKILL"), timeoutMs);
    p.on("error", (e) => { clearTimeout(t); reject(e); });
    p.on("close", (code) => {
      clearTimeout(t);
      if (code === 0) resolve(out);
      else reject(new Error(err.split(/\r?\n/).filter(Boolean).slice(-3).join(" ") || `${path.basename(bin)} exited with ${code}`));
    });
  });
}

type Probe = { duration: number | null; width: number | null; height: number | null; vcodec: string | null; acodec: string | null };

async function probe(file: string): Promise<Probe> {
  const out = await run(ffprobeBin(), ["-v", "error", "-show_entries", "format=duration:stream=codec_type,codec_name,width,height", "-of", "json", file], 60_000);
  const j = JSON.parse(out) as { format?: { duration?: string }; streams?: Array<{ codec_type: string; codec_name: string; width?: number; height?: number }> };
  const v = j.streams?.find((s) => s.codec_type === "video");
  const a = j.streams?.find((s) => s.codec_type === "audio");
  return { duration: j.format?.duration ? Number(j.format.duration) : null, width: v?.width ?? null, height: v?.height ?? null, vcodec: v?.codec_name ?? null, acodec: a?.codec_name ?? null };
}

/** ffmpeg settings: visually lossless-looking H.264 for phone footage at a fraction of the size. Tunable by env. */
export function videoArgs(input: string, output: string): string[] {
  const crf = String(Math.min(32, Math.max(18, Number(process.env.VIDEO_CRF) || 24)));
  const preset = /^(ultrafast|superfast|veryfast|faster|fast|medium|slow|slower)$/.test(process.env.VIDEO_PRESET ?? "") ? process.env.VIDEO_PRESET! : "slow";
  const max = Math.min(3840, Math.max(480, Number(process.env.VIDEO_MAX_DIM) || 1920));
  return [
    "-y", "-hide_banner", "-i", input,
    "-map", "0:v:0", "-map", "0:a:0?", "-map_metadata", "-1", "-map_chapters", "-1",
    "-vf", `scale='min(${max},iw)':'min(${max},ih)':force_original_aspect_ratio=decrease:force_divisible_by=2,fps=fps='min(30,source_fps)'`,
    "-c:v", "libx264", "-preset", preset, "-crf", crf, "-pix_fmt", "yuv420p", "-profile:v", "high",
    "-c:a", "aac", "-b:a", "128k", "-ac", "2",
    "-movflags", "+faststart", output,
  ];
}

async function processVideo(mediaId: number): Promise<void> {
  const [m] = await query<{ id: number; incoming_key: string | null; sha256: string; original_bytes: number | null; project_id: number | null; processing_status: string }>(
    `SELECT m.id, m.incoming_key, m.sha256, m.original_bytes, m.processing_status,
            (SELECT pm.project_id FROM project_media pm WHERE pm.media_id = m.id ORDER BY pm.added_at LIMIT 1) project_id
       FROM media_assets m WHERE m.id = ?`, [mediaId],
  );
  if (!m || m.processing_status !== "processing" || !m.incoming_key) return;
  const src = path.join(VIDEO_QUEUE_DIR(), path.basename(m.incoming_key));
  const out = `${src}.out.mp4`;
  const posterJpg = `${src}.poster.jpg`;
  try {
    const before = await probe(src);
    await run(ffmpegBin(), videoArgs(src, out), 60 * 60 * 1000);
    let final = out;
    // Already-efficient phone MP4 (H.264/AAC) that would not shrink: keep its stream, only strip metadata + fast-start.
    const outSize = (await stat(out)).size;
    const srcSize = (await stat(src)).size;
    if (outSize >= srcSize * 0.95 && before.vcodec === "h264" && (!before.acodec || before.acodec === "aac")) {
      const remux = `${src}.remux.mp4`;
      await run(ffmpegBin(), ["-y", "-hide_banner", "-i", src, "-map", "0:v:0", "-map", "0:a:0?", "-map_metadata", "-1", "-c", "copy", "-movflags", "+faststart", remux], 10 * 60 * 1000);
      if ((await stat(remux)).size < outSize) final = remux;
    }
    const after = await probe(final);
    const seek = after.duration && after.duration > 2 ? 1 : 0;
    await run(ffmpegBin(), ["-y", "-hide_banner", "-ss", String(seek), "-i", final, "-frames:v", "1", "-vf", "scale='min(1280,iw)':-2", "-q:v", "3", posterJpg], 60_000);
    const body = await readFile(final);
    const key = `projects/${m.project_id ?? "shared"}/${m.sha256.slice(0, 16)}.mp4`;
    await putFile(key, body, "video/mp4");
    let posterKey: string | null = null;
    try {
      const poster = await compressImage(await readFile(posterJpg), false);
      posterKey = `projects/${m.project_id ?? "shared"}/${m.sha256.slice(0, 16)}-poster.webp`;
      await putFile(posterKey, poster.buf, "image/webp");
    } catch {
      posterKey = null;
    }
    await pool().query(
      `UPDATE media_assets SET processing_status = 'ready', processing_error = NULL, storage_key = ?, poster_key = ?, incoming_key = NULL, mime = 'video/mp4',
              bytes = ?, width = ?, height = ?, duration_s = ? WHERE id = ?`,
      [key, posterKey, body.length, after.width, after.height, after.duration == null ? null : Math.round(after.duration * 100) / 100, mediaId],
    );
    await rm(src, { force: true });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    const hint = /ENOENT/.test(msg) ? "ffmpeg is not installed on the server (set FFMPEG_PATH)." : msg;
    await pool().query("UPDATE media_assets SET processing_status = 'failed', processing_error = ? WHERE id = ?", [hint.slice(0, 500), mediaId]);
  } finally {
    for (const f of [out, posterJpg, `${src}.remux.mp4`]) await rm(f, { force: true });
  }
}

/** Failed video: try the compression again (the original is kept until it succeeds). */
export async function retryVideo(projectId: number, mediaId: number, userId: number): Promise<void> {
  const [r] = await query<RowDataPacket>(
    `SELECT m.id FROM media_assets m JOIN project_media pm ON pm.media_id = m.id
      WHERE pm.project_id = ? AND m.id = ? AND m.kind = 'video' AND m.incoming_key IS NOT NULL`, [projectId, mediaId],
  );
  if (!r) throw new Error("Nothing to retry for this video.");
  await pool().query("UPDATE media_assets SET processing_status = 'processing', processing_error = NULL WHERE id = ?", [mediaId]);
  await writeAudit(null, userId, "media.retry_video", "project", projectId, { after: { mediaId } });
  enqueueVideo(mediaId);
}

/* ---------- Editing ---------- */

/** Title and type of a project's photo / video / document. Moving between photo, video and document families is refused. */
export async function updateMediaMeta(projectId: number, mediaId: number, title: string, role: string, userId: number): Promise<void> {
  if (!isMediaRole(role)) throw new Error("Unknown type.");
  if (title.length > 200) throw new Error("Title is too long (200 characters max).");
  const [row] = await query<{ role: string; kind: string; title: string | null; mime: string | null }>(
    "SELECT pm.role, pm.title, m.kind, m.mime FROM project_media pm JOIN media_assets m ON m.id = pm.media_id WHERE pm.project_id = ? AND pm.media_id = ?",
    [projectId, mediaId],
  );
  if (!row) throw new Error("This file is no longer on the project.");
  const isVideo = row.kind === "video" || row.kind === "video_embed";
  if (isVideo !== isVideoRole(role)) throw new Error(isVideo ? "A video can only have a video type." : "Only videos can have a video type.");
  if ((row.kind === "brochure_pdf" || row.mime === "application/pdf") && !isDocRole(role)) throw new Error("A PDF can only have a document type.");
  await pool().query("UPDATE project_media SET title = ?, role = ? WHERE project_id = ? AND media_id = ?", [title.trim() || null, role, projectId, mediaId]);
  if (!isVideo) {
    // Images follow their type: plan drawings render as plans, photos as photos. Internal documents are never public.
    const kind = row.kind === "brochure_pdf" ? "brochure_pdf" : ["floor_plan", "unit_layout", "master_plan"].includes(role) ? "floor_plan" : "image";
    const internal = INTERNAL_DOC_ROLES.has(role);
    await pool().query(
      `UPDATE media_assets SET asset_type = ?, kind = ?${internal ? ", rights = 'link_only', display_approved = 0" : ""} WHERE id = ?`,
      [assetTypeFor(role), kind, mediaId],
    );
  }
  await writeAudit(null, userId, "media.update_meta", "project", projectId, { before: { title: row.title, role: row.role }, after: { mediaId, title, role } });
}

/** Cover photo: the first image on project cards. */
export async function setCover(projectId: number, mediaId: number, userId: number): Promise<void> {
  const [m] = await query<{ is_public: number; kind: string }>(
    "SELECT m.is_public, m.kind FROM media_assets m JOIN project_media pm ON pm.media_id = m.id WHERE pm.project_id = ? AND m.id = ?", [projectId, mediaId],
  );
  if (!m || m.kind !== "image") throw new Error("Only a photo can be the cover.");
  if (!Number(m.is_public)) throw new Error("Give this photo display rights first: hidden photos cannot be the cover.");
  await pool().query(
    "UPDATE media_assets m SET is_primary = CASE WHEN m.id = ? THEN 1 ELSE 0 END FROM project_media pm WHERE pm.media_id = m.id AND pm.project_id = ? AND m.kind = 'image'",
    [mediaId, projectId],
  );
  await pool().query("UPDATE media_assets SET display_approved = 1, review_status = 'approved', reviewed_by = ?, reviewed_at = UTC_TIMESTAMP() WHERE id = ?", [userId, mediaId]);
  await writeAudit(null, userId, "media.set_cover", "project", projectId, { after: { mediaId } });
}

/** Move a file one place earlier or later in the project's list. */
export async function moveMedia(projectId: number, mediaId: number, dir: -1 | 1, userId: number): Promise<void> {
  const rows = await query<{ media_id: number }>("SELECT media_id FROM project_media WHERE project_id = ? ORDER BY sort, media_id", [projectId]);
  const ids = rows.map((r) => Number(r.media_id));
  const i = ids.indexOf(mediaId);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= ids.length) return;
  [ids[i], ids[j]] = [ids[j], ids[i]];
  const conn = await pool().getConnection();
  try {
    await conn.beginTransaction();
    for (let k = 0; k < ids.length; k++) await conn.query("UPDATE project_media SET sort = ? WHERE project_id = ? AND media_id = ?", [k + 1, projectId, ids[k]]);
    await writeAudit(conn, userId, "media.reorder", "project", projectId, { after: { mediaId, dir } });
    await conn.commit();
  } catch (e) {
    await conn.rollback().catch(() => {});
    throw e;
  } finally {
    conn.release();
  }
}

/** Deletes a project's file; the stored file goes when no other project uses it. */
export async function deleteMedia(projectId: number, mediaId: number, userId: number): Promise<void> {
  const keys: string[] = [];
  let incoming: string | null = null;
  const conn = await pool().getConnection();
  try {
    await conn.beginTransaction();
    const [[row]] = await conn.query<RowDataPacket[]>(
      "SELECT pm.role, pm.title, m.kind, m.storage_key, m.poster_key, m.incoming_key FROM project_media pm JOIN media_assets m ON m.id = pm.media_id WHERE pm.project_id = ? AND pm.media_id = ? FOR UPDATE",
      [projectId, mediaId],
    );
    if (!row) throw new Error("This file is no longer on the project.");
    await conn.query("DELETE FROM project_media WHERE project_id = ? AND media_id = ?", [projectId, mediaId]);
    const [[left]] = await conn.query<RowDataPacket[]>("SELECT COUNT(*) n FROM project_media WHERE media_id = ?", [mediaId]);
    if (Number(left.n) === 0) {
      if (row.storage_key) keys.push(row.storage_key);
      if (row.poster_key) keys.push(row.poster_key);
      incoming = row.incoming_key;
      await conn.query("DELETE FROM media_assets WHERE id = ?", [mediaId]);
    }
    await writeAudit(conn, userId, "media.delete", "project", projectId, { before: { mediaId, role: row.role, title: row.title, kind: row.kind } });
    await conn.commit();
  } catch (e) {
    await conn.rollback().catch(() => {});
    throw e;
  } finally {
    conn.release();
  }
  for (const k of keys) await deleteFile(k).catch(() => {});
  if (incoming) await rm(path.join(VIDEO_QUEUE_DIR(), path.basename(incoming)), { force: true });
}

/* ---------- Reading ---------- */

export type FieldMedia = {
  id: number; kind: string; role: string; title: string | null; url: string | null; posterUrl: string | null; mime: string | null;
  width: number | null; height: number | null; bytes: number | null; originalBytes: number | null; durationS: number | null;
  status: "ready" | "processing" | "failed"; error: string | null; isPublic: boolean; isPrimary: boolean;
  rights: string; rightsHolder: string | null; attribution: string | null; evidenceUrl: string | null;
  addedBy: string | null; addedAt: string | null;
};

export async function listProjectMedia(projectId: number): Promise<FieldMedia[]> {
  const rows = await query<{
    id: number; kind: string; role: string; title: string | null; storage_key: string | null; external_url: string | null; poster_key: string | null; mime: string | null;
    width: number | null; height: number | null; bytes: number | null; original_bytes: number | null; duration_s: string | null; processing_status: "ready" | "processing" | "failed";
    processing_error: string | null; is_public: number; is_primary: number; rights: string; rights_holder: string | null; attribution: string | null;
    permission_evidence_url: string | null; who: string | null; added_at: string | null;
  }>(
    `SELECT m.id, m.kind, pm.role, pm.title, m.storage_key, m.external_url, m.poster_key, m.mime, m.width, m.height, m.bytes, m.original_bytes, m.duration_s,
            m.processing_status, m.processing_error, m.is_public, m.is_primary, m.rights, m.rights_holder, m.attribution, m.permission_evidence_url,
            COALESCE(u.full_name, u.email, u.phone) who, DATE_FORMAT(pm.added_at, '%Y-%m-%d %H:%i') added_at
       FROM project_media pm JOIN media_assets m ON m.id = pm.media_id LEFT JOIN users u ON u.id = COALESCE(pm.added_by, m.uploaded_by)
      WHERE pm.project_id = ? ORDER BY pm.sort, m.id`,
    [projectId],
  );
  return rows.map((r) => ({
    id: Number(r.id), kind: r.kind, role: r.role, title: r.title,
    url: r.storage_key ? publicUrl(r.storage_key) : r.external_url, posterUrl: r.poster_key ? publicUrl(r.poster_key) : null, mime: r.mime,
    width: r.width, height: r.height, bytes: r.bytes == null ? null : Number(r.bytes), originalBytes: r.original_bytes == null ? null : Number(r.original_bytes),
    durationS: r.duration_s == null ? null : Number(r.duration_s), status: r.processing_status, error: r.processing_error,
    isPublic: !!Number(r.is_public), isPrimary: !!Number(r.is_primary), rights: r.rights, rightsHolder: r.rights_holder, attribution: r.attribution,
    evidenceUrl: r.permission_evidence_url, addedBy: r.who, addedAt: r.added_at,
  }));
}

/** Resolves when every queued video has finished processing (for scripts that import videos, e.g. scripts/mpe-media.ts). */
export async function videoQueueIdle(): Promise<void> {
  let last: Promise<void> | null = null;
  while (last !== queue().chain) {
    last = queue().chain;
    await last;
  }
}
