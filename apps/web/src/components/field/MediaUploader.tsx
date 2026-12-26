"use client";

import { useRouter } from "next/navigation";
import { useId, useRef, useState } from "react";
import { ArrowCounterClockwise, Camera, CheckCircle, FileText, UploadSimple, VideoCamera, WarningCircle, X } from "@/components/icons";
import { btn, inputCls } from "@/components/ui";
import { DOC_ROLES, formatBytes, PHOTO_ROLES, VIDEO_ROLES } from "@/lib/field/media-types";
import { uploadFile, type UploadDone } from "@/lib/field/upload-client";
import { CameraCapture } from "./CameraCapture";

/**
 * Staff upload panel (owner request 2026-12-16): pick files, use the phone camera (native capture, works over http too),
 * or the in-app camera. Files upload in resumable chunks; photos and videos are compressed on the server.
 */
type Item = { key: string; file: File; role: string; sent: number; state: "queued" | "uploading" | "done" | "error"; result?: UploadDone; error?: string };
type Visibility = "owned" | "developer_permission" | "unknown";

const VISIBILITY: Record<Visibility, string> = {
  owned: "Public: we took it (our own photo / video)",
  developer_permission: "Public: developer's material, shared with permission",
  unknown: "Staff only (not shown on the public page)",
};

export function MediaUploader({ projectId, mode, developerName }: { projectId: number; mode: "media" | "documents"; developerName?: string | null }) {
  const router = useRouter();
  const uid = useId();
  const id = (k: string) => `${uid}-${k}`;
  const docs = mode === "documents";
  const [photoRole, setPhotoRole] = useState<string>("gallery");
  const [videoRole, setVideoRole] = useState<string>("walkthrough");
  const [docRole, setDocRole] = useState<string>("floor_plan");
  const [title, setTitle] = useState("");
  const [visibility, setVisibility] = useState<Visibility>(docs ? "unknown" : "owned");
  const [evidence, setEvidence] = useState("");
  const [items, setItems] = useState<Item[]>([]);
  const [camera, setCamera] = useState<"photo" | "video" | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const busy = useRef(false);
  const abort = useRef<AbortController | null>(null);

  const patch = (key: string, p: Partial<Item>) => setItems((xs) => xs.map((x) => (x.key === key ? { ...x, ...p } : x)));

  const roleFor = (f: File) => (docs ? docRole : f.type.startsWith("video/") ? videoRole : photoRole);

  const meta = (role: string) => ({
    projectId, role, title: title.trim(),
    rights: visibility, rightsHolder: visibility === "developer_permission" ? developerName ?? "" : "",
    attribution: visibility === "developer_permission" ? developerName ?? "" : "", evidenceUrl: visibility === "developer_permission" ? evidence.trim() : "",
  });

  const runQueue = async (queue: Item[]) => {
    if (busy.current) return;
    busy.current = true;
    abort.current = new AbortController();
    let any = false;
    for (const it of queue) {
      patch(it.key, { state: "uploading", sent: 0, error: undefined });
      try {
        const result = await uploadFile(it.file, meta(it.role), (sent) => patch(it.key, { sent }), abort.current.signal);
        patch(it.key, { state: "done", sent: it.file.size, result });
        any = true;
      } catch (e) {
        patch(it.key, { state: "error", error: (e as Error).name === "AbortError" ? "Cancelled." : (e as Error).message });
      }
    }
    busy.current = false;
    if (any) router.refresh();
  };

  const add = (files: FileList | File[] | null) => {
    if (!files || !files.length) return;
    if (visibility === "developer_permission" && evidence.trim().length < 5) {
      setFormError("Say where the developer's permission is recorded (e.g. “Email from developer, 12 Dec 2026”), or choose another visibility.");
      return;
    }
    setFormError(null);
    const next = Array.from(files).map((file) => ({ key: `${file.name}-${file.size}-${Math.random().toString(36).slice(2)}`, file, role: roleFor(file), sent: 0, state: "queued" as const }));
    setItems((xs) => [...xs, ...next]);
    void runQueue(next);
  };

  const retry = (it: Item) => void runQueue([{ ...it, role: it.role }]);
  const pickRef = useRef<HTMLInputElement>(null);
  const photoRef = useRef<HTMLInputElement>(null);
  const videoRef = useRef<HTMLInputElement>(null);
  const accept = docs ? "application/pdf,image/jpeg,image/png,image/webp,image/heic" : "image/jpeg,image/png,image/webp,image/heic,video/*";

  return (
    <div className="space-y-4 rounded-md border border-line bg-surface-2 p-4" data-uploader={mode}>
      <h3 className="text-base font-semibold text-ink">{docs ? "Add documents" : "Add photos and videos"}</h3>
      <div className="grid gap-4 sm:grid-cols-2">
        {docs ? (
          <div>
            <label htmlFor={id("doc")} className="block text-sm font-medium text-ink">Document type</label>
            <select id={id("doc")} value={docRole} onChange={(e) => setDocRole(e.target.value)} className={inputCls}>
              {DOC_ROLES.map((r) => <option key={r.code} value={r.code}>{r.label}</option>)}
            </select>
          </div>
        ) : (
          <>
            <div>
              <label htmlFor={id("photo")} className="block text-sm font-medium text-ink">Photos are</label>
              <select id={id("photo")} value={photoRole} onChange={(e) => setPhotoRole(e.target.value)} className={inputCls}>
                {PHOTO_ROLES.map((r) => <option key={r.code} value={r.code}>{r.label}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor={id("video")} className="block text-sm font-medium text-ink">Videos are</label>
              <select id={id("video")} value={videoRole} onChange={(e) => setVideoRole(e.target.value)} className={inputCls}>
                {VIDEO_ROLES.map((r) => <option key={r.code} value={r.code}>{r.label}</option>)}
              </select>
            </div>
          </>
        )}
        <div>
          <label htmlFor={id("title")} className="block text-sm font-medium text-ink">Title <span className="font-normal text-ink-3">(optional)</span></label>
          <input id={id("title")} value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} placeholder={docs ? "e.g. Wing A, 2 BHK typical floor" : "e.g. Clubhouse, Tower B lobby"} className={inputCls} />
        </div>
        <div>
          <label htmlFor={id("vis")} className="block text-sm font-medium text-ink">Who can see it</label>
          <select id={id("vis")} value={visibility} onChange={(e) => setVisibility(e.target.value as Visibility)} className={inputCls} aria-describedby={id("vis-hint")}>
            {(Object.keys(VISIBILITY) as Visibility[]).map((v) => <option key={v} value={v}>{VISIBILITY[v]}</option>)}
          </select>
          <p id={id("vis-hint")} className="mt-1 text-xs text-ink-3">
            {docs ? "Price sheets, payment plans, approvals and legal documents always stay staff-only." : "You can change this later for each item."}
          </p>
        </div>
        {visibility === "developer_permission" && (
          <div className="sm:col-span-2">
            <label htmlFor={id("ev")} className="block text-sm font-medium text-ink">Permission evidence</label>
            <input id={id("ev")} value={evidence} onChange={(e) => setEvidence(e.target.value)} placeholder="e.g. Email from the developer's marketing team, 12 Dec 2026" className={inputCls} />
          </div>
        )}
      </div>

      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={() => pickRef.current?.click()} className={btn({ variant: "primary" })}>
          {docs ? <FileText size={20} aria-hidden /> : <UploadSimple size={20} aria-hidden />}
          Choose files
        </button>
        <button type="button" onClick={() => photoRef.current?.click()} className={btn({ variant: "secondary" })}>
          <Camera size={20} aria-hidden /> {docs ? "Photograph a document" : "Take photo"}
        </button>
        {!docs && (
          <>
            <button type="button" onClick={() => videoRef.current?.click()} className={btn({ variant: "secondary" })}>
              <VideoCamera size={20} aria-hidden /> Record video
            </button>
            <button type="button" onClick={() => setCamera("photo")} className={btn({ variant: "ghost" })}>
              <Camera size={20} aria-hidden /> In-app camera
            </button>
            <button type="button" onClick={() => setCamera("video")} className={btn({ variant: "ghost" })}>
              <VideoCamera size={20} aria-hidden /> In-app video
            </button>
          </>
        )}
        <input ref={pickRef} type="file" multiple accept={accept} className="sr-only" tabIndex={-1} aria-label={docs ? "Choose documents" : "Choose photos or videos"} onChange={(e) => { add(e.target.files); e.target.value = ""; }} />
        <input ref={photoRef} type="file" accept="image/*" capture="environment" className="sr-only" tabIndex={-1} aria-label="Take a photo with the camera" onChange={(e) => { add(e.target.files); e.target.value = ""; }} />
        <input ref={videoRef} type="file" accept="video/*" capture="environment" className="sr-only" tabIndex={-1} aria-label="Record a video with the camera" onChange={(e) => { add(e.target.files); e.target.value = ""; }} />
      </div>
      <p className="text-xs text-ink-3">
        {docs
          ? "PDF or photos (JPEG, PNG, WebP), up to 50 MB each. Photos of documents are sharpened for reading and compressed."
          : "Photos are resized and compressed (location data removed). Videos up to 1 GB are compressed to high-quality MP4 after upload; large videos take a few minutes."}
      </p>
      {formError && <p role="alert" className="text-sm text-danger">{formError}</p>}

      {items.length > 0 && (
        <ul className="space-y-2" aria-label="Uploads" aria-live="polite">
          {items.map((it) => {
            const pct = it.file.size ? Math.round((it.sent / it.file.size) * 100) : 0;
            return (
              <li key={it.key} className="rounded-md border border-line bg-surface p-3 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="min-w-0 truncate font-medium text-ink">{it.file.name}</span>
                  <span className="shrink-0 tabular-nums text-ink-2">{formatBytes(it.file.size)}</span>
                </div>
                {it.state === "uploading" || it.state === "queued" ? (
                  <div className="mt-2 flex items-center gap-2">
                    <progress max={100} value={pct} className="h-2 w-full accent-accent" aria-label={`Uploading ${it.file.name}`} />
                    <span className="w-10 text-right text-xs tabular-nums text-ink-2">{it.state === "queued" ? "…" : `${pct}%`}</span>
                    {it.state === "uploading" && (
                      <button type="button" onClick={() => abort.current?.abort()} className={btn({ variant: "ghost", size: "sm" })} aria-label="Cancel uploads">
                        <X size={16} aria-hidden />
                      </button>
                    )}
                  </div>
                ) : it.state === "done" ? (
                  <p className="mt-1 flex items-center gap-1.5 text-verified">
                    <CheckCircle size={16} aria-hidden />
                    {it.result?.duplicate
                      ? "Already uploaded before: linked to this project."
                      : it.result?.status === "processing"
                        ? "Uploaded. Compressing the video in the background…"
                        : it.result && it.result.originalBytes > it.result.bytes
                          ? `Uploaded and compressed: ${formatBytes(it.result.originalBytes)} → ${formatBytes(it.result.bytes)}.`
                          : "Uploaded."}
                  </p>
                ) : (
                  <div className="mt-1 flex flex-wrap items-center gap-2 text-danger">
                    <WarningCircle size={16} aria-hidden />
                    <span className="min-w-0 flex-1">{it.error}</span>
                    <button type="button" onClick={() => retry(it)} className={btn({ variant: "secondary", size: "sm" })}>
                      <ArrowCounterClockwise size={16} aria-hidden /> Retry
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {camera && <CameraCapture mode={camera} onCapture={(f) => add([f])} onClose={() => setCamera(null)} />}
    </div>
  );
}
