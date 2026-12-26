/**
 * Browser side of the chunked staff upload (/api/admin/uploads). Each chunk is retried with back-off; on a 409 the
 * server says how many bytes it already has and the upload resumes from there (dropped mobile connections).
 */
export type UploadMetaIn = {
  projectId: number; role: string; title: string; rights: string; rightsHolder: string; attribution: string; evidenceUrl: string;
};

export type UploadDone = { mediaId: number; kind: "image" | "pdf" | "video"; status: "ready" | "processing"; duplicate?: boolean; bytes: number; originalBytes: number };

const API = "/api/admin/uploads";

async function json<T>(r: Response): Promise<T> {
  const body = (await r.json().catch(() => ({}))) as T & { error?: string };
  if (!r.ok && r.status !== 409) throw new Error(body.error ?? `Upload failed (${r.status}).`);
  return body;
}

/** PUT one chunk with upload progress (fetch has no upload progress events). */
function putChunk(url: string, blob: Blob, onBytes: (n: number) => void, signal?: AbortSignal): Promise<{ status: number; received: number; error?: string }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);
    xhr.setRequestHeader("Content-Type", "application/octet-stream");
    xhr.upload.onprogress = (e) => onBytes(e.loaded);
    xhr.onload = () => {
      let body: { received?: number; error?: string } = {};
      try { body = JSON.parse(xhr.responseText); } catch { /* not JSON */ }
      resolve({ status: xhr.status, received: Number(body.received ?? -1), error: body.error });
    };
    xhr.onerror = () => reject(new Error("Network error"));
    xhr.ontimeout = () => reject(new Error("Network timeout"));
    xhr.timeout = 120_000;
    signal?.addEventListener("abort", () => xhr.abort());
    xhr.onabort = () => reject(new DOMException("Cancelled", "AbortError"));
    xhr.send(blob);
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function uploadFile(file: File, meta: UploadMetaIn, onProgress: (sent: number, total: number) => void, signal?: AbortSignal): Promise<UploadDone> {
  const start = await json<{ id: string; chunkBytes: number }>(await fetch(`${API}?op=start`, {
    method: "POST", headers: { "Content-Type": "application/json" }, signal,
    body: JSON.stringify({ ...meta, fileName: file.name, size: file.size }),
  }));
  const chunk = start.chunkBytes || 8 * 1024 * 1024;
  let offset = 0;
  let failures = 0;
  while (offset < file.size) {
    if (signal?.aborted) throw new DOMException("Cancelled", "AbortError");
    const blob = file.slice(offset, Math.min(file.size, offset + chunk));
    try {
      const r = await putChunk(`${API}?id=${start.id}&offset=${offset}`, blob, (n) => onProgress(offset + n, file.size), signal);
      if (r.status === 200 || r.status === 409) {
        if (r.received < 0) throw new Error("Unexpected server reply.");
        offset = r.received;
        failures = 0;
        onProgress(offset, file.size);
        continue;
      }
      if (r.status >= 400 && r.status < 500) throw Object.assign(new Error(r.error ?? `Upload refused (${r.status}).`), { fatal: true });
      throw new Error(r.error ?? `Server error (${r.status}).`);
    } catch (e) {
      if ((e as { fatal?: boolean }).fatal || (e as Error).name === "AbortError") throw e;
      if (++failures > 6) throw new Error("The connection keeps dropping. Try again when the signal is better: the upload resumes where it stopped.");
      await sleep(Math.min(15_000, 1000 * 2 ** failures));
    }
  }
  const done = await json<UploadDone>(await fetch(`${API}?op=complete&id=${start.id}&projectId=${meta.projectId}`, { method: "POST", signal }));
  return done;
}
