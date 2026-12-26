import "server-only";
import { mkdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

/**
 * File storage. Uses S3-compatible storage (Cloudflare R2, AWS S3, MinIO…) when S3_* env vars are set;
 * otherwise the local disk under public/uploads (development / single-server installs).
 */
export type StoredFile = { key: string; url: string };

const s3Configured = () =>
  Boolean(process.env.S3_ENDPOINT && process.env.S3_BUCKET && process.env.S3_ACCESS_KEY_ID && process.env.S3_SECRET_ACCESS_KEY);

export function storageMode(): "s3" | "local" {
  return s3Configured() ? "s3" : "local";
}

export function publicUrl(key: string): string {
  if (storageMode() === "s3") return `${(process.env.S3_PUBLIC_BASE_URL ?? "").replace(/\/$/, "")}/${key}`;
  return `/uploads/${key}`;
}

export async function putFile(key: string, body: Buffer, contentType: string): Promise<StoredFile> {
  if (!/^[a-z0-9/_.-]+$/i.test(key) || key.includes("..")) throw new Error("Invalid storage key");
  if (storageMode() === "s3") {
    const { S3Client, PutObjectCommand } = await import("@aws-sdk/client-s3");
    const client = new S3Client({
      region: process.env.S3_REGION ?? "auto",
      endpoint: process.env.S3_ENDPOINT,
      credentials: { accessKeyId: process.env.S3_ACCESS_KEY_ID!, secretAccessKey: process.env.S3_SECRET_ACCESS_KEY! },
    });
    await client.send(new PutObjectCommand({ Bucket: process.env.S3_BUCKET!, Key: key, Body: body, ContentType: contentType, CacheControl: "public, max-age=31536000, immutable" }));
  } else {
    const file = path.join(process.cwd(), "public", "uploads", key);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, body);
  }
  return { key, url: publicUrl(key) };
}

export async function deleteFile(key: string): Promise<void> {
  if (storageMode() === "s3") {
    const { S3Client, DeleteObjectCommand } = await import("@aws-sdk/client-s3");
    const client = new S3Client({
      region: process.env.S3_REGION ?? "auto",
      endpoint: process.env.S3_ENDPOINT,
      credentials: { accessKeyId: process.env.S3_ACCESS_KEY_ID!, secretAccessKey: process.env.S3_SECRET_ACCESS_KEY! },
    });
    await client.send(new DeleteObjectCommand({ Bucket: process.env.S3_BUCKET!, Key: key }));
  } else {
    await unlink(path.join(process.cwd(), "public", "uploads", key)).catch(() => {});
  }
}
