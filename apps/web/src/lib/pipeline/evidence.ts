import "server-only";
/**
 * Raw evidence store (spec rule 8): every fetched HTML/JSON/PDF is kept at
 *   raw/{source}/{entity}/{fetched_at}.{ext}
 * so any field can be re-parsed without fetching again.
 *   - S3 configured (S3_* env vars): stored through src/lib/storage.ts putFile under that key.
 *     NOTE: use a PRIVATE bucket (or a bucket policy that denies public reads on raw/) for evidence.
 *   - otherwise: <repo>/data/raw/... on local disk (NOT public/uploads: raw evidence is never served).
 * A raw_evidence row records source, entity, fetched_at, path, sha256, mime, bytes and job.
 * Identical content for the same (source, entity) is stored once (same sha256 → existing path returned).
 */
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { ResultSetHeader, RowDataPacket } from "@/lib/pg-compat";
import { pool } from "../db";
import { putFile, storageMode } from "../storage";
import { istIso, toUtcSql } from "./contract";
import { dataDir } from "./paths";

const MIME: Record<string, string> = {
  html: "text/html", htm: "text/html", json: "application/json", pdf: "application/pdf", xml: "application/xml",
  txt: "text/plain", csv: "text/csv", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", svg: "image/svg+xml",
};

/** `2026-11-17T15:04:05.123+05:30` → `20261117T150405.123IST` (storage keys allow only [a-z0-9/_.-]). */
export function evidenceStamp(fetchedAt: Date): string {
  return istIso(fetchedAt).replace(/[-:]/g, "").replace("+0530", "IST");
}

export function evidenceKey(source: string, entityId: string, fetchedAt: Date, ext: string): string {
  if (!/^[a-z0-9_]{1,64}$/.test(source)) throw new Error(`Invalid evidence source "${source}"`);
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(entityId)) throw new Error(`Invalid evidence entity "${entityId}"`);
  const e = ext.toLowerCase().replace(/^\./, "");
  if (!/^[a-z0-9]{1,8}$/.test(e)) throw new Error(`Invalid evidence extension "${ext}"`);
  return `raw/${source}/${entityId}/${evidenceStamp(fetchedAt)}.${e}`;
}

export type SavedEvidence = { id: number; path: string; sha256: string; bytes: number; reused: boolean };

export async function saveEvidence(input: {
  source: string;
  entityId: string;
  body: Buffer | string;
  ext: string;
  mime?: string;
  fetchedAt?: Date;
  jobId?: number | null;
  dryRun?: boolean;
}): Promise<SavedEvidence> {
  const fetchedAt = input.fetchedAt ?? new Date();
  const buf = typeof input.body === "string" ? Buffer.from(input.body, "utf8") : input.body;
  const sha256 = createHash("sha256").update(buf).digest("hex");
  const key = evidenceKey(input.source, input.entityId, fetchedAt, input.ext);
  const mime = input.mime ?? MIME[input.ext.toLowerCase().replace(/^\./, "")] ?? "application/octet-stream";
  if (input.dryRun) return { id: 0, path: key, sha256, bytes: buf.byteLength, reused: false };

  const [same] = await pool().query<RowDataPacket[]>(
    "SELECT id, path FROM raw_evidence WHERE source = ? AND entity_id = ? AND sha256 = ? ORDER BY id LIMIT 1",
    [input.source, input.entityId, sha256],
  );
  if (same.length) return { id: Number(same[0].id), path: same[0].path, sha256, bytes: buf.byteLength, reused: true };

  if (storageMode() === "s3") {
    await putFile(key, buf, mime);
  } else {
    const file = path.join(dataDir(), ...key.split("/"));
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, buf);
  }
  const [r] = await pool().query<ResultSetHeader>(
    "INSERT INTO raw_evidence (source, entity_id, fetched_at, path, sha256, mime, bytes, job_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    [input.source, input.entityId, toUtcSql(fetchedAt), key, sha256, mime, buf.byteLength, input.jobId ?? null],
  );
  return { id: r.insertId, path: key, sha256, bytes: buf.byteLength, reused: false };
}

/** Local path of a stored evidence key (local mode only). */
export function localEvidencePath(key: string): string {
  return path.join(dataDir(), ...key.split("/"));
}
