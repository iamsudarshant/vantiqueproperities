"use client";

import { useActionState, useEffect, useId } from "react";
import { useRouter } from "next/navigation";
import { FormMessage } from "@/components/admin/Field";
import { SubmitButton } from "@/components/admin/FormControls";
import { ArrowCounterClockwise, ArrowDown, ArrowUp, CircleNotch, Eye, EyeSlash, FilePdf, FloppyDisk, PencilSimple, Star, Trash, WarningCircle, YoutubeLogo } from "@/components/icons";
import { btn, inputCls } from "@/components/ui";
import { RIGHTS, RIGHTS_LABEL } from "@/lib/media";
import { DOC_ROLES, formatBytes, INTERNAL_DOC_ROLES, PHOTO_ROLES, roleLabel, VIDEO_ROLES } from "@/lib/field/media-types";
import type { FieldMedia } from "@/lib/field/media-store";
import { mediaRightsAction } from "@/app/admin/projects/actions";
import { mediaCoverAction, mediaDeleteAction, mediaMetaAction, mediaMoveAction, videoRetryAction } from "@/app/admin/projects/field-actions";

/** Staff view of a project's photos, videos or documents with edit, cover, order, rights and delete. */
export function MediaList({ projectId, items, mode }: { projectId: number; items: FieldMedia[]; mode: "media" | "documents" }) {
  const router = useRouter();
  const processing = items.some((m) => m.status === "processing");
  // While a video compresses, refresh every 10 s so it appears when ready.
  useEffect(() => {
    if (!processing) return;
    const t = setInterval(() => router.refresh(), 10_000);
    return () => clearInterval(t);
  }, [processing, router]);
  if (!items.length) return null;
  return (
    <ul className={`grid gap-4 ${mode === "media" ? "sm:grid-cols-2 xl:grid-cols-3" : "lg:grid-cols-2"}`} data-media-list={mode}>
      {items.map((m, i) => <MediaCard key={m.id} projectId={projectId} m={m} mode={mode} first={i === 0} last={i === items.length - 1} />)}
    </ul>
  );
}

function Hidden({ name, value }: { name: string; value: string | number }) {
  return <input type="hidden" name={name} value={value} />;
}

function Preview({ m }: { m: FieldMedia }) {
  const label = m.title ?? roleLabel(m.role);
  if (m.kind === "video") {
    if (m.status === "processing") {
      return (
        <div className="flex h-full flex-col items-center justify-center gap-2 text-sm text-ink-2" role="status">
          <CircleNotch size={24} aria-hidden className="animate-spin" />
          Compressing video ({formatBytes(m.originalBytes)})…
        </div>
      );
    }
    if (m.status === "failed") {
      return <div className="flex h-full flex-col items-center justify-center gap-2 p-3 text-center text-sm text-danger"><WarningCircle size={24} aria-hidden />Compression failed</div>;
    }
    return <video src={m.url ?? undefined} poster={m.posterUrl ?? undefined} controls preload="none" playsInline className="h-full w-full bg-black object-contain" aria-label={label} />;
  }
  if (m.kind === "video_embed") {
    return (
      <a href={m.url ?? "#"} target="_blank" rel="noopener noreferrer" className="flex h-full flex-col items-center justify-center gap-1 text-accent">
        <YoutubeLogo size={24} aria-hidden /><span className="text-sm font-medium underline">Watch video</span><span className="sr-only">(opens in a new tab)</span>
      </a>
    );
  }
  if (m.kind === "brochure_pdf" || m.mime === "application/pdf") {
    return (
      <a href={m.url ?? "#"} target="_blank" rel="noopener noreferrer" className="flex h-full flex-col items-center justify-center gap-1 text-accent">
        <FilePdf size={28} aria-hidden /><span className="text-sm font-medium underline">Open PDF</span><span className="sr-only">(opens in a new tab)</span>
      </a>
    );
  }
  return (
    <a href={m.url ?? "#"} target="_blank" rel="noopener noreferrer" className="block h-full">
      {/* eslint-disable-next-line @next/next/no-img-element -- admin preview of storage URLs */}
      <img src={m.url ?? ""} alt={label} loading="lazy" className="h-full w-full object-cover" />
    </a>
  );
}

function MediaCard({ projectId, m, mode, first, last }: { projectId: number; m: FieldMedia; mode: "media" | "documents"; first: boolean; last: boolean }) {
  const uid = useId();
  const [ms, metaAction] = useActionState(mediaMetaAction, {});
  const [ds, delAction] = useActionState(mediaDeleteAction, {});
  const [cs, coverAction] = useActionState(mediaCoverAction, {});
  const [vs, moveAction] = useActionState(mediaMoveAction, {});
  const [rs, retryAction] = useActionState(videoRetryAction, {});
  const [ri, rightsAction] = useActionState(mediaRightsAction, {});
  const isVideo = m.kind === "video" || m.kind === "video_embed";
  const isPdf = m.kind === "brochure_pdf" || m.mime === "application/pdf";
  const roles = mode === "documents" ? DOC_ROLES : isVideo ? VIDEO_ROLES : PHOTO_ROLES;
  const internal = INTERNAL_DOC_ROLES.has(m.role);
  const saved = m.originalBytes && m.bytes && m.originalBytes > m.bytes ? `${formatBytes(m.originalBytes)} → ${formatBytes(m.bytes)}` : formatBytes(m.bytes);
  const msg = ([ms, ds, cs, vs, rs, ri] as Array<{ ok?: boolean; message?: string; at?: number }>).filter((s) => s.message).sort((a, b) => (b.at ?? 0) - (a.at ?? 0))[0];

  return (
    <li className="space-y-3 rounded-lg border border-line bg-surface p-3 text-sm" data-media-id={m.id}>
      <div className={`relative overflow-hidden rounded-md bg-surface-3 ${mode === "documents" ? "h-32" : "h-44"}`}>
        <Preview m={m} />
        <span className="pointer-events-none absolute left-2 top-2 flex gap-1">
          <span className="rounded bg-surface/90 px-1.5 py-0.5 text-xs font-medium text-ink">{roleLabel(m.role)}</span>
          {m.isPrimary && <span className="inline-flex items-center gap-1 rounded bg-accent px-1.5 py-0.5 text-xs font-semibold text-white"><Star size={12} weight="fill" aria-hidden />Cover</span>}
        </span>
      </div>
      <div className="space-y-0.5">
        {m.title && <p className="font-medium text-ink wrap-anywhere">{m.title}</p>}
        <p className={`flex items-center gap-1.5 text-xs font-medium ${m.isPublic && !internal ? "text-verified" : "text-ink-2"}`}>
          {m.isPublic && !internal ? <Eye size={14} aria-hidden /> : <EyeSlash size={14} aria-hidden />}
          {m.isPublic && !internal ? "Shown publicly" : "Staff only"}
        </p>
        <p className="text-xs text-ink-3">
          {[saved, m.durationS ? `${Math.floor(m.durationS / 60)}:${String(Math.round(m.durationS % 60)).padStart(2, "0")} min` : null, m.width && m.height ? `${m.width}×${m.height}` : null].filter(Boolean).join(" · ")}
        </p>
        {(m.addedBy || m.addedAt) && <p className="text-xs text-ink-3">Added {m.addedBy ? `by ${m.addedBy}` : ""} {m.addedAt ? `on ${m.addedAt} UTC` : ""}</p>}
        {m.status === "failed" && m.error && <p className="text-xs text-danger wrap-anywhere">{m.error}</p>}
      </div>

      <div className="flex flex-wrap gap-1.5">
        <form action={moveAction}>
          <Hidden name="projectId" value={projectId} /><Hidden name="mediaId" value={m.id} /><Hidden name="dir" value="up" />
          <button type="submit" disabled={first} className={btn({ variant: "ghost", size: "sm" })} aria-label={`Move ${m.title ?? roleLabel(m.role)} earlier`}><ArrowUp size={16} aria-hidden /></button>
        </form>
        <form action={moveAction}>
          <Hidden name="projectId" value={projectId} /><Hidden name="mediaId" value={m.id} /><Hidden name="dir" value="down" />
          <button type="submit" disabled={last} className={btn({ variant: "ghost", size: "sm" })} aria-label={`Move ${m.title ?? roleLabel(m.role)} later`}><ArrowDown size={16} aria-hidden /></button>
        </form>
        {m.kind === "image" && !m.isPrimary && m.isPublic && (
          <form action={coverAction}>
            <Hidden name="projectId" value={projectId} /><Hidden name="mediaId" value={m.id} />
            <SubmitButton variant="secondary" size="sm" pendingLabel="Saving…" icon={<Star size={16} aria-hidden />}>Make cover</SubmitButton>
          </form>
        )}
        {m.status === "failed" && (
          <form action={retryAction}>
            <Hidden name="projectId" value={projectId} /><Hidden name="mediaId" value={m.id} />
            <SubmitButton variant="secondary" size="sm" pendingLabel="Retrying…" icon={<ArrowCounterClockwise size={16} aria-hidden />}>Retry compression</SubmitButton>
          </form>
        )}
        <form action={delAction}>
          <Hidden name="projectId" value={projectId} /><Hidden name="mediaId" value={m.id} />
          <SubmitButton variant="danger" size="sm" pendingLabel="Deleting…" icon={<Trash size={16} aria-hidden />} confirm={`Delete this ${mode === "documents" ? "document" : isVideo ? "video" : "photo"}? This cannot be undone.`}>
            Delete<span className="sr-only"> {m.title ?? roleLabel(m.role)}</span>
          </SubmitButton>
        </form>
      </div>

      <details className="rounded-md border border-line">
        <summary className="tap flex cursor-pointer items-center gap-1.5 rounded-md px-3 py-2 font-medium text-ink hover:bg-surface-2">
          <PencilSimple size={16} aria-hidden /> Edit details
        </summary>
        <div className="space-y-4 border-t border-line p-3">
          <form action={metaAction} className="space-y-2">
            <Hidden name="projectId" value={projectId} /><Hidden name="mediaId" value={m.id} />
            <label htmlFor={`${uid}-t`} className="block text-xs font-medium text-ink">Title</label>
            <input id={`${uid}-t`} name="title" defaultValue={m.title ?? ""} maxLength={200} className={inputCls} />
            <label htmlFor={`${uid}-r`} className="block text-xs font-medium text-ink">Type</label>
            <select id={`${uid}-r`} name="role" defaultValue={roles.some((r) => r.code === m.role) ? m.role : roles[0].code} className={inputCls}>
              {(isPdf ? DOC_ROLES : roles).map((r) => <option key={r.code} value={r.code}>{r.label}</option>)}
            </select>
            <SubmitButton variant="secondary" size="sm" pendingLabel="Saving…" icon={<FloppyDisk size={16} aria-hidden />}>Save</SubmitButton>
          </form>
          {!internal && m.kind !== "video_embed" && (
            <form action={rightsAction} className="space-y-2 border-t border-line pt-3">
              <Hidden name="projectId" value={projectId} /><Hidden name="mediaId" value={m.id} />
              <label htmlFor={`${uid}-rg`} className="block text-xs font-medium text-ink">Display rights</label>
              <select id={`${uid}-rg`} name="rights" defaultValue={(RIGHTS as readonly string[]).includes(m.rights) ? m.rights : "unknown"} className={inputCls}>
                {RIGHTS.filter((r) => r !== "platform_embed").map((r) => <option key={r} value={r}>{RIGHTS_LABEL[r]}</option>)}
              </select>
              <label htmlFor={`${uid}-h`} className="block text-xs font-medium text-ink">Rights holder</label>
              <input id={`${uid}-h`} name="rightsHolder" defaultValue={m.rightsHolder ?? ""} className={inputCls} />
              <label htmlFor={`${uid}-a`} className="block text-xs font-medium text-ink">Credit line</label>
              <input id={`${uid}-a`} name="attribution" defaultValue={m.attribution ?? ""} className={inputCls} />
              <label htmlFor={`${uid}-e`} className="block text-xs font-medium text-ink">Permission / licence evidence</label>
              <input id={`${uid}-e`} name="evidenceUrl" defaultValue={m.evidenceUrl ?? ""} placeholder="Needed for licensed or developer material" className={inputCls} />
              <SubmitButton variant="secondary" size="sm" pendingLabel="Saving…" icon={<FloppyDisk size={16} aria-hidden />}>Update rights</SubmitButton>
            </form>
          )}
        </div>
      </details>
      {msg && <FormMessage ok={msg.ok} message={msg.message} />}
    </li>
  );
}
