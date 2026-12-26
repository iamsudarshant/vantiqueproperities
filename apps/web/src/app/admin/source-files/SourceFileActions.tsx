"use client";

import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { ArrowsClockwise, Check, MagnifyingGlassPlus, X } from "@/components/icons";
import { btn, inputCls } from "@/components/ui";
import { applyToProjectAction, rejectFieldAction, reprocessFailedAction, verifyFieldAction, type DdActionResult } from "@/lib/dd/actions";
import type { MergeReport } from "@/lib/dd/merge";

function Status({ r }: { r: { ok: boolean; message?: string } | null }) {
  return (
    <span role="status" aria-live="polite" className={`text-xs ${r?.ok ? "text-verified" : "text-danger"}`}>
      {r?.message ?? ""}
    </span>
  );
}

/** "Reprocess failed" (dd.image_analysis with mode=failed). */
export function ReprocessFailedButton({ canRun, failed }: { canRun: boolean; failed: number }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [r, setR] = useState<DdActionResult | null>(null);
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <button
        type="button"
        className={btn({ variant: "secondary" })}
        disabled={!canRun || pending || failed === 0}
        title={canRun ? undefined : "Admins only"}
        onClick={() => {
          if (!window.confirm(`Reprocess ${failed} failed file(s) in the background?`)) return;
          start(async () => {
            setR(await reprocessFailedAction());
            router.refresh();
          });
        }}
      >
        <ArrowsClockwise size={20} aria-hidden />
        {pending ? "Starting…" : "Reprocess failed"}
      </button>
      <Status r={r} />
    </span>
  );
}

/** The evidence image in a scroll box (fit width or actual size). Team-only; no file names or tile labels shown. */
export function FileViewer({ src, alt }: { src: string; alt: string }) {
  const [zoom, setZoom] = useState(false);
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-ink-2">Evidence image</p>
        <button type="button" onClick={() => setZoom((z) => !z)} aria-pressed={zoom} className={btn({ variant: "ghost", size: "sm" })}>
          <MagnifyingGlassPlus size={16} aria-hidden />{zoom ? "Fit width" : "Actual size"}
        </button>
      </div>
      <div role="group" aria-label="Evidence image (scrollable)" tabIndex={0}
        className="h-[60vh] overflow-auto rounded-lg border border-line bg-surface-2 shadow-xs focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent lg:h-[calc(100dvh-180px)]">
        {/* eslint-disable-next-line @next/next/no-img-element -- admin-only streamed evidence; dimensions unknown up front */}
        <img src={src} alt={alt} className={zoom ? "max-w-none" : "h-auto w-full"} />
      </div>
    </div>
  );
}

/** Verify / reject one extracted field (editor and above). Rejection needs a short note. */
export function FieldReview({ fieldId, status, canReview }: { fieldId: number; status: string; canReview: boolean }) {
  const router = useRouter();
  const uid = useId();
  const [pending, start] = useTransition();
  const [r, setR] = useState<DdActionResult | null>(null);
  const [rejecting, setRejecting] = useState(false);
  const [note, setNote] = useState("");
  if (!canReview) return null;
  const run = (fn: () => Promise<DdActionResult>) => start(async () => {
    const res = await fn();
    setR(res);
    if (res.ok) {
      setRejecting(false);
      router.refresh();
    }
  });
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {status !== "verified" && (
        <button type="button" disabled={pending} onClick={() => run(() => verifyFieldAction(fieldId))} className={btn({ variant: "secondary", size: "sm" })}>
          <Check size={16} aria-hidden />Verify
        </button>
      )}
      {status !== "rejected" && !rejecting && (
        <button type="button" disabled={pending} onClick={() => setRejecting(true)} className={btn({ variant: "danger", size: "sm" })}>
          <X size={16} aria-hidden />Reject
        </button>
      )}
      {rejecting && (
        <form className="flex flex-wrap items-center gap-1.5" onSubmit={(e) => { e.preventDefault(); if (note.trim()) run(() => rejectFieldAction(fieldId, note)); }}>
          <label htmlFor={`${uid}-n`} className="sr-only">Why is this value wrong?</label>
          <input id={`${uid}-n`} value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} required placeholder="Why is it wrong?" className={`${inputCls} h-8 w-48 py-1`} />
          <button type="submit" disabled={pending || !note.trim()} className={btn({ variant: "danger", size: "sm" })}>Reject</button>
          <button type="button" onClick={() => setRejecting(false)} className={btn({ variant: "ghost", size: "sm" })}>Cancel</button>
        </form>
      )}
      <Status r={r} />
    </div>
  );
}

const fmt = (v: unknown) => (v == null ? "—" : typeof v === "object" ? JSON.stringify(v) : String(v));

/** Apply to project (admin): dry-run diff first, then apply exactly that preview. */
export function ApplyPanel({ reraId }: { reraId: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [preview, setPreview] = useState<MergeReport | null>(null);
  const [r, setR] = useState<DdActionResult | null>(null);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" disabled={pending} className={btn({ variant: "secondary" })}
          onClick={() => start(async () => {
            const res = await applyToProjectAction(reraId, true);
            setR(res);
            setPreview(res.ok ? res.report ?? null : null);
          })}>
          {pending && !preview ? "Comparing…" : "Preview changes (dry run)"}
        </button>
        {preview && (
          <button type="button" disabled={pending || preview.changes.length === 0} className={btn({ variant: "primary" })}
            onClick={() => {
              if (!window.confirm(`Apply ${preview.changes.length} change(s) to ${reraId}? Every change is audited; conflicts keep both values.`)) return;
              start(async () => {
                const res = await applyToProjectAction(reraId, false);
                setR(res);
                setPreview(null);
                router.refresh();
              });
            }}>
            Apply {preview.changes.length} change(s)
          </button>
        )}
        <Status r={r} />
      </div>
      {preview && (
        <div className="space-y-2 text-sm">
          <p className="text-ink-2">
            Preview for <span className="font-mono">{preview.registrationNo}</span>: {preview.changes.length} change(s), {preview.unchanged} unchanged, {preview.conflicts.length} conflict(s), {preview.skipped.length} skipped.
            {preview.newProjectCandidate && " No project exists for this registration yet; applying creates nothing until it is imported."}
          </p>
          {preview.changes.length > 0 && (
            <div role="group" aria-label="Changes preview" tabIndex={0} className="max-h-80 overflow-auto rounded-md border border-line">
              <table className="w-full min-w-[560px] border-separate border-spacing-0 text-xs">
                <thead><tr>{["Table", "Field", "Before", "After", "Op"].map((h) => <th key={h} scope="col" className="sticky top-0 border-b border-line bg-surface-2 px-2 py-1.5 text-left font-semibold uppercase tracking-[0.06em] text-ink-2">{h}</th>)}</tr></thead>
                <tbody>
                  {preview.changes.map((c, i) => (
                    <tr key={i}>
                      <td className="border-b border-line px-2 py-1 font-mono">{c.table}</td>
                      <td className="border-b border-line px-2 py-1 font-mono">{c.field}</td>
                      <td className="wrap-anywhere border-b border-line px-2 py-1 text-ink-2">{fmt(c.before)}</td>
                      <td className="wrap-anywhere border-b border-line px-2 py-1 text-ink">{fmt(c.after)}</td>
                      <td className="border-b border-line px-2 py-1">{c.op}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {preview.conflicts.length > 0 && (
            <ul className="list-disc space-y-0.5 pl-5 text-xs text-ink-2">
              {preview.conflicts.map((c, i) => <li key={i}><span className="font-mono">{c.field}</span>: current {fmt(c.ours)} vs source file {fmt(c.theirs)} ({c.source}); both kept</li>)}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
