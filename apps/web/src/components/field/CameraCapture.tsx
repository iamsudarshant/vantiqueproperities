"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Camera, CameraRotate, Check, Record, StopCircle, X } from "@/components/icons";
import { btn } from "@/components/ui";

/**
 * In-app camera (owner request 2026-12-16) for laptops and phones: live photo or video capture. Video is compressed
 * while it records (capped bitrate, ≤ 1080p) and again on the server. Needs a secure context (https or localhost);
 * the native "Take photo" / "Record video" buttons of MediaUploader work everywhere.
 */
type Mode = "photo" | "video";

const VIDEO_TYPES = ["video/mp4;codecs=avc1.640028,mp4a.40.2", "video/mp4", "video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm"];
/** About 2.5 Mbit/s: clear 1080p walkthroughs at ~19 MB a minute before server compression. */
const VIDEO_BPS = 2_500_000;

const stamp = () => new Date().toISOString().replace(/[-:]/g, "").replace(/\..+/, "").replace("T", "-");

export function CameraCapture({ mode, onCapture, onClose }: { mode: Mode; onCapture: (file: File) => void; onClose: () => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const recRef = useRef<MediaRecorder | null>(null);
  const chunks = useRef<Blob[]>([]);
  const [facing, setFacing] = useState<"environment" | "user">("environment");
  const [error, setError] = useState<string | null>(null);
  const [recording, setRecording] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [preview, setPreview] = useState<{ file: File; url: string } | null>(null);

  const stop = useCallback(() => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
  }, []);

  useEffect(() => {
    dialogRef.current?.showModal();
    return () => stop();
  }, [stop]);

  useEffect(() => {
    if (preview) return;
    let cancelled = false;
    (async () => {
      setError(null);
      if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
        setError("The in-app camera needs a secure connection (https://). Use “Take photo” or “Record video” instead: they open your phone's camera.");
        return;
      }
      try {
        stop();
        const s = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: facing }, width: { ideal: 1920 }, height: { ideal: 1080 } },
          audio: mode === "video",
        });
        if (cancelled) { s.getTracks().forEach((t) => t.stop()); return; }
        streamRef.current = s;
        if (videoRef.current) {
          videoRef.current.srcObject = s;
          await videoRef.current.play().catch(() => {});
        }
      } catch (e) {
        const name = (e as DOMException).name;
        setError(name === "NotAllowedError" ? "Camera permission was refused. Allow the camera for this site in the browser settings." : "No camera could be opened on this device.");
      }
    })();
    return () => { cancelled = true; };
  }, [facing, mode, preview, stop]);

  useEffect(() => {
    if (!recording) return;
    const t = setInterval(() => setSeconds((s) => s + 1), 1000);
    return () => clearInterval(t);
  }, [recording]);

  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview.url); }, [preview]);

  const takePhoto = () => {
    const v = videoRef.current;
    if (!v || !v.videoWidth) return;
    const c = document.createElement("canvas");
    c.width = v.videoWidth;
    c.height = v.videoHeight;
    c.getContext("2d")!.drawImage(v, 0, 0);
    c.toBlob((b) => {
      if (!b) return;
      const file = new File([b], `photo-${stamp()}.jpg`, { type: "image/jpeg" });
      setPreview({ file, url: URL.createObjectURL(b) });
      stop();
    }, "image/jpeg", 0.92);
  };

  const startRec = () => {
    const s = streamRef.current;
    if (!s) return;
    const type = VIDEO_TYPES.find((t) => MediaRecorder.isTypeSupported(t)) ?? "";
    const rec = new MediaRecorder(s, { ...(type ? { mimeType: type } : {}), videoBitsPerSecond: VIDEO_BPS, audioBitsPerSecond: 128_000 });
    chunks.current = [];
    rec.ondataavailable = (e) => { if (e.data.size) chunks.current.push(e.data); };
    rec.onstop = () => {
      const mime = rec.mimeType || type || "video/webm";
      const blob = new Blob(chunks.current, { type: mime });
      const file = new File([blob], `video-${stamp()}.${mime.includes("mp4") ? "mp4" : "webm"}`, { type: mime });
      setPreview({ file, url: URL.createObjectURL(blob) });
      stop();
    };
    rec.start(1000);
    recRef.current = rec;
    setSeconds(0);
    setRecording(true);
  };

  const stopRec = () => {
    recRef.current?.stop();
    setRecording(false);
  };

  const close = () => {
    if (recording) recRef.current?.stop();
    stop();
    dialogRef.current?.close();
    onClose();
  };

  const mmss = `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;

  return (
    <dialog
      ref={dialogRef}
      onCancel={(e) => { e.preventDefault(); close(); }}
      aria-label={mode === "photo" ? "Take a photo" : "Record a video"}
      className="m-auto w-[min(96vw,56rem)] rounded-lg border border-line bg-surface p-0 text-ink shadow-xl backdrop:bg-black/60"
    >
      <div className="flex items-center justify-between border-b border-line px-4 py-2">
        <p className="font-semibold">{mode === "photo" ? "Take a photo" : "Record a video"}</p>
        <button type="button" onClick={close} className={btn({ variant: "ghost", size: "sm" })} aria-label="Close camera">
          <X size={20} aria-hidden />
        </button>
      </div>
      <div className="relative bg-black">
        {preview ? (
          mode === "photo" ? (
            // eslint-disable-next-line @next/next/no-img-element -- local capture preview (blob URL)
            <img src={preview.url} alt="Captured photo preview" className="mx-auto max-h-[70vh] w-full object-contain" />
          ) : (
            <video src={preview.url} controls playsInline className="mx-auto max-h-[70vh] w-full" />
          )
        ) : (
          <video ref={videoRef} muted playsInline className="mx-auto max-h-[70vh] min-h-48 w-full object-contain" aria-label="Camera view" />
        )}
        {recording && (
          <span className="absolute left-3 top-3 inline-flex items-center gap-1.5 rounded-full bg-danger px-2.5 py-1 text-xs font-semibold text-white" role="status">
            <span className="h-2 w-2 animate-pulse rounded-full bg-white" aria-hidden /> REC {mmss}
          </span>
        )}
      </div>
      {error && <p role="alert" className="px-4 pt-3 text-sm text-danger">{error}</p>}
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
        {preview ? (
          <>
            <p className="text-sm text-ink-2">{(preview.file.size / 1024 / 1024).toFixed(1)} MB. It is compressed further when uploaded.</p>
            <div className="flex gap-2">
              <button type="button" onClick={() => setPreview(null)} className={btn({ variant: "secondary" })}>Retake</button>
              <button type="button" onClick={() => { onCapture(preview.file); close(); }} className={btn({ variant: "primary" })}>
                <Check size={20} aria-hidden /> Use this {mode}
              </button>
            </div>
          </>
        ) : (
          <>
            <button type="button" onClick={() => setFacing((f) => (f === "environment" ? "user" : "environment"))} disabled={recording || !!error} className={btn({ variant: "secondary" })}>
              <CameraRotate size={20} aria-hidden /> Switch camera
            </button>
            {mode === "photo" ? (
              <button type="button" onClick={takePhoto} disabled={!!error} className={btn({ variant: "primary" })}>
                <Camera size={20} aria-hidden /> Take photo
              </button>
            ) : recording ? (
              <button type="button" onClick={stopRec} className={btn({ variant: "danger" })}>
                <StopCircle size={20} aria-hidden /> Stop ({mmss})
              </button>
            ) : (
              <button type="button" onClick={startRec} disabled={!!error} className={btn({ variant: "primary" })}>
                <Record size={20} aria-hidden /> Start recording
              </button>
            )}
          </>
        )}
      </div>
    </dialog>
  );
}
