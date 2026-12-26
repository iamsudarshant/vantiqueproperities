"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useState, useTransition } from "react";
import { startJobAction } from "@/app/admin/jobs/actions";
import { Play } from "../icons";
import { btn, inputCls, labelCls } from "../ui";
import { Badge, type BadgeTone } from "./Page";

export type JobChip = { id: number; status: "queued" | "running" | "done" | "failed"; createdAt: string; startedAt: string | null; finishedAt: string | null } | null;

const TONE: Record<string, { tone: BadgeTone; label: string }> = {
  queued: { tone: "info", label: "Queued" },
  running: { tone: "indicative", label: "Running" },
  done: { tone: "verified", label: "Done" },
  failed: { tone: "danger", label: "Failed" },
};

/** "Run now" for one allowlisted job kind, with a status chip and the last-run time. Polls while it runs. */
export function JobRunButton({
  kind, label, last, canRun, phases, confirmText,
}: {
  kind: string;
  label: string;
  last: JobChip;
  canRun: boolean;
  /** Pipeline only: phase choices. */
  phases?: number[];
  confirmText?: string;
}) {
  const router = useRouter();
  const uid = useId();
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [phase, setPhase] = useState(String(phases?.[0] ?? ""));
  const active = last?.status === "queued" || last?.status === "running";

  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => router.refresh(), 5000);
    return () => clearInterval(t);
  }, [active, router]);

  const run = () => {
    if (!window.confirm(confirmText ?? `Start “${label}” now? It runs in the background and follows the collector's own robots.txt and rate limits.`)) return;
    start(async () => {
      const r = await startJobAction(kind, phases ? { phase: Number(phase) } : undefined);
      setMsg({ ok: r.ok, text: r.message });
      router.refresh();
    });
  };

  const st = last ? TONE[last.status] : null;
  const when = last ? (last.finishedAt ?? last.startedAt ?? last.createdAt) : null;
  return (
    <div className="flex flex-wrap items-end gap-2" data-job-kind={kind}>
      {phases && (
        <div>
          <label htmlFor={`${uid}-ph`} className={labelCls}>Phase</label>
          <select id={`${uid}-ph`} value={phase} onChange={(e) => setPhase(e.target.value)} className={`${inputCls} tap mt-1 w-auto`}>
            {phases.map((p) => <option key={p} value={p}>Phase {p}</option>)}
          </select>
        </div>
      )}
      <button type="button" disabled={!canRun || pending || active} onClick={run} className={btn({ variant: "secondary", size: "sm", className: "tap" })}
        title={canRun ? undefined : "Admins only"}>
        <Play size={16} aria-hidden />
        {pending ? "Starting…" : label}
      </button>
      <span className="flex flex-wrap items-center gap-2 self-center text-xs text-ink-3" role="status" aria-live="polite">
        {st ? <Badge tone={st.tone}>{st.label}</Badge> : <Badge>Never run</Badge>}
        {last && when && (
          <Link href={`/admin/jobs?kind=${encodeURIComponent(kind)}`} className="underline decoration-line-strong underline-offset-2 hover:text-accent">
            #{last.id} · {last.status === "running" ? "started" : last.status === "queued" ? "queued" : "last run"} {when} UTC
          </Link>
        )}
        {msg && <span className={msg.ok ? "text-verified" : "text-danger"}>{msg.text}</span>}
      </span>
    </div>
  );
}
