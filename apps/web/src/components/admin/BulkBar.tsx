"use client";

import { useRouter } from "next/navigation";
import { createContext, useContext, useId, useMemo, useRef, useState, useTransition, type ReactNode } from "react";
import type { BulkInput, BulkKey, BulkResult } from "@/lib/bulk/batch";
import { Check, Checks, Warning, X } from "../icons";
import { btn, inputCls, labelCls, type BtnVariant } from "../ui";

/**
 * Bulk review for admin queues: per-row checkboxes, "select all on this page", "<verb> selected" and
 * "<verb> all matching current filter (N)". Every run is bounded server-side (≤ 1000 items, ~50 s); when items
 * remain, "Continue" resumes from where the server stopped. A native <dialog> confirms every run with the exact count.
 */

type Sel = { selected: Set<BulkKey>; toggle: (id: BulkKey, on: boolean) => void; setAll: (on: boolean) => void; pageIds: BulkKey[]; clear: () => void };
const SelCtx = createContext<Sel | null>(null);

export function BulkProvider({ pageIds, children }: { pageIds: BulkKey[]; children: ReactNode }) {
  const [selected, setSelected] = useState<Set<BulkKey>>(() => new Set());
  const value = useMemo<Sel>(() => ({
    selected,
    pageIds,
    toggle: (id, on) => setSelected((s) => {
      const n = new Set(s);
      if (on) n.add(id);
      else n.delete(id);
      return n;
    }),
    setAll: (on) => setSelected(on ? new Set(pageIds) : new Set()),
    clear: () => setSelected(new Set()),
  }), [selected, pageIds]);
  return <SelCtx.Provider value={value}>{children}</SelCtx.Provider>;
}

function useSel(): Sel {
  const s = useContext(SelCtx);
  if (!s) throw new Error("BulkProvider missing");
  return s;
}

/** Row checkbox (44 px tap target via the label). */
export function RowSelect({ id, label }: { id: BulkKey; label: string }) {
  const s = useSel();
  const uid = useId();
  return (
    <label htmlFor={uid} className="tap inline-flex shrink-0 cursor-pointer items-center justify-center rounded-md hover:bg-surface-2" data-bulk-row={String(id)}>
      <input id={uid} type="checkbox" checked={s.selected.has(id)} onChange={(e) => s.toggle(id, e.target.checked)} className="h-4 w-4 accent-accent" />
      <span className="sr-only">Select {label}</span>
    </label>
  );
}

export type BulkDecision = {
  decision: string;
  /** Button verb, e.g. "Approve" / "Confirm" / "Reject". */
  label: string;
  /** Past tense for messages, e.g. "Approved". */
  past: string;
  variant?: BtnVariant;
  /** Reviewer note: required (e.g. rejections) or optional. */
  note?: "required" | "optional";
  noteLabel?: string;
  noteMin?: number;
  /** Attestation checkbox text that must be ticked (e.g. asset display rights). */
  attest?: string;
  /** Offer "<label> all matching current filter (N)". */
  allowAll?: boolean;
  /** Count for this decision's "all matching" run when it differs from the bar's total (extra safety rules). */
  total?: number;
  /** Extra explanation of what "all matching" includes for this decision. */
  allNote?: string;
  /** Shown in the confirmation dialog. */
  warning?: string;
  irreversible?: string;
};

export type BulkPreset = { key: string; label: string; decision: string; filter: Record<string, string>; count: number; warning?: string };

type Target = { kind: "selected"; ids: BulkKey[] } | { kind: "all"; filter: Record<string, string>; count: number; label: string; warning?: string };

export function BulkBar({
  action, decisions, total, filter, noun, presets = [], allWarning,
}: {
  action: (input: BulkInput) => Promise<BulkResult>;
  decisions: BulkDecision[];
  /** Items matching the current filter (server count). */
  total: number;
  /** Exactly the filters the page is showing (filterParams). */
  filter: Record<string, string>;
  /** Plural noun, e.g. "candidates". */
  noun: string;
  /** Extra "all matching" variants with their own (safer) filter, e.g. brands. */
  presets?: BulkPreset[];
  /** Warning for every "all matching" run. */
  allWarning?: string;
}) {
  const s = useSel();
  const router = useRouter();
  const uid = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [pending, start] = useTransition();
  const [pendingRun, setPendingRun] = useState<{ d: BulkDecision; t: Target } | null>(null);
  const [note, setNote] = useState("");
  const [attested, setAttested] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; text: string; errors?: string[] } | null>(null);
  const [cont, setCont] = useState<{ d: BulkDecision; t: Target; input: BulkInput; totals: { done: number; failed: number } } | null>(null);

  const selectedOnPage = s.pageIds.filter((id) => s.selected.has(id));
  const allOnPage = s.pageIds.length > 0 && selectedOnPage.length === s.pageIds.length;
  const someOnPage = selectedOnPage.length > 0 && !allOnPage;

  const open = (d: BulkDecision, t: Target) => {
    setPendingRun({ d, t });
    setNote("");
    setAttested(false);
    dialog.current?.showModal();
  };

  const exec = (d: BulkDecision, t: Target, input: BulkInput, totals = { done: 0, failed: 0 }) => {
    start(async () => {
      let res: BulkResult;
      try {
        res = await action(input);
      } catch (e) {
        res = { ok: false, message: e instanceof Error ? e.message : "Bulk action failed.", done: 0, failed: 0, remaining: 0 };
      }
      if (!res.ok) {
        setStatus({ ok: false, text: res.message });
        setCont(null);
        return;
      }
      const sum = { done: totals.done + res.done, failed: totals.failed + res.failed };
      setStatus({
        ok: res.failed === 0,
        text: `${d.past} ${sum.done.toLocaleString("en-IN")}, failed ${sum.failed.toLocaleString("en-IN")}, remaining ${res.remaining.toLocaleString("en-IN")}.`,
        errors: res.errors,
      });
      if (res.remaining > 0) {
        const next: BulkInput = input.mode === "ids"
          ? { ...input, ids: (res.remainingIds ?? []) as never }
          : { ...input, after: (res.after ?? null) as never };
        setCont({ d, t, input: next, totals: sum });
      } else setCont(null);
      if (t.kind === "selected") s.clear();
      router.refresh();
    });
  };

  const confirmRun = () => {
    if (!pendingRun) return;
    const { d, t } = pendingRun;
    const common = { decision: d.decision, note: d.note ? note.trim() : undefined, attest: d.attest ? attested : undefined };
    const input: BulkInput = t.kind === "selected"
      ? ({ ...common, mode: "ids", ids: t.ids } as BulkInput)
      : ({ ...common, mode: "all", after: null, filter: t.filter } as BulkInput);
    dialog.current?.close();
    setStatus(null);
    exec(d, t, input);
  };

  const noteOk = !pendingRun?.d.note || pendingRun.d.note === "optional" || note.trim().length >= (pendingRun.d.noteMin ?? 1);
  const attestOk = !pendingRun?.d.attest || attested;
  const count = pendingRun ? (pendingRun.t.kind === "selected" ? pendingRun.t.ids.length : pendingRun.t.count) : 0;

  return (
    <div className="space-y-2" data-bulk-bar>
      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-accent/25 bg-accent-soft/60 p-2 text-sm" role="group" aria-label={`Bulk actions for ${noun}`}>
        <label className="tap inline-flex cursor-pointer items-center gap-2 rounded-md px-2 font-medium text-ink">
          <input
            type="checkbox"
            checked={allOnPage}
            ref={(el) => { if (el) el.indeterminate = someOnPage; }}
            onChange={(e) => s.setAll(e.target.checked)}
            disabled={s.pageIds.length === 0}
            className="h-4 w-4 accent-accent"
          />
          Select all on this page
        </label>
        <span className="text-ink-2 tabular-nums" aria-live="polite">{s.selected.size.toLocaleString("en-IN")} selected</span>
        <span className="flex flex-wrap items-center gap-2 sm:ml-auto">
          {decisions.map((d) => (
            <button key={`sel-${d.decision}`} type="button" disabled={pending || s.selected.size === 0}
              onClick={() => open(d, { kind: "selected", ids: [...s.selected] })}
              className={btn({ variant: d.variant ?? "secondary", size: "sm", className: "tap" })}>
              {d.variant === "danger" || d.decision.startsWith("reject") || d.decision.startsWith("dismiss") ? <X size={16} aria-hidden /> : <Check size={16} aria-hidden />}
              <span>{d.label} selected</span>
            </button>
          ))}
          {decisions.filter((d) => d.allowAll).map((d) => {
            const n = d.total ?? total;
            return (
              <button key={`all-${d.decision}`} type="button" disabled={pending || n === 0} title={d.allNote}
                onClick={() => open(d, { kind: "all", filter, count: n, label: `${d.label} all matching current filter`, warning: [allWarning, d.allNote].filter(Boolean).join(" ") || undefined })}
                className={btn({ variant: d.variant === "danger" ? "danger" : "primary", size: "sm", className: "tap" })}>
                <Checks size={16} aria-hidden />
                <span>{d.label} all matching current filter (<span className="tabular-nums">{n.toLocaleString("en-IN")}</span>)</span>
              </button>
            );
          })}
          {presets.map((p) => {
            const d = decisions.find((x) => x.decision === p.decision);
            if (!d) return null;
            return (
              <button key={p.key} type="button" disabled={pending || p.count === 0}
                onClick={() => open(d, { kind: "all", filter: p.filter, count: p.count, label: p.label, warning: p.warning })}
                className={btn({ variant: "secondary", size: "sm", className: "tap" })}>
                <Checks size={16} aria-hidden />
                <span>{p.label} (<span className="tabular-nums">{p.count.toLocaleString("en-IN")}</span>)</span>
              </button>
            );
          })}
        </span>
      </div>

      <div role="status" aria-live="polite" className="min-h-0">
        {pending && <p className="text-sm text-ink-2">Working… large runs stop after about 50 seconds and can be continued.</p>}
        {!pending && status && (
          <div className={`flex flex-wrap items-center gap-3 rounded-md border px-3 py-2 text-sm ${status.ok ? "border-verified/30 bg-verified-soft text-verified" : "border-danger/30 bg-danger-soft text-danger"}`}>
            <span className="font-medium">{status.text}</span>
            {cont && (
              <button type="button" onClick={() => exec(cont.d, cont.t, cont.input, cont.totals)} className={btn({ variant: "primary", size: "sm", className: "tap" })}>
                Continue
              </button>
            )}
            {status.errors && status.errors.length > 0 && (
              <ul className="w-full list-disc pl-5 text-xs text-ink-2">
                {status.errors.map((e) => <li key={e}>{e}</li>)}
              </ul>
            )}
          </div>
        )}
      </div>

      <dialog ref={dialog} aria-labelledby={`${uid}-t`} className="m-auto w-[min(32rem,calc(100vw-2rem))] rounded-xl border border-line bg-surface p-0 text-ink shadow-xl backdrop:bg-ink/40"
        onClose={() => setPendingRun(null)}>
        {pendingRun && (
          <form method="dialog" className="space-y-3 p-4" onSubmit={(e) => { e.preventDefault(); if (noteOk && attestOk) confirmRun(); }}>
            <h2 id={`${uid}-t`} className="font-display text-lg font-semibold">
              {pendingRun.t.kind === "selected" ? `${pendingRun.d.label} ${count.toLocaleString("en-IN")} selected ${noun}?` : `${pendingRun.t.label}?`}
            </h2>
            <p className="text-sm text-ink-2">
              This will {pendingRun.d.label.toLowerCase()} <strong className="tabular-nums text-ink">{count.toLocaleString("en-IN")}</strong> {noun}
              {pendingRun.t.kind === "all" ? " matching the current filter" : ""}, one at a time with the same checks as the single action.
              Items that fail a check are skipped and reported.
            </p>
            {pendingRun.t.kind === "all" && Object.keys(pendingRun.t.filter).length > 0 && (
              <p className="wrap-anywhere rounded-md bg-surface-2 px-3 py-2 font-mono text-xs text-ink-2">
                Filter: {Object.entries(pendingRun.t.filter).map(([k, v]) => `${k}=${v}`).join(" · ")}
              </p>
            )}
            {(pendingRun.t.kind === "all" ? pendingRun.t.warning : undefined) && (
              <p className="flex gap-2 rounded-md border border-indicative/30 bg-indicative-soft px-3 py-2 text-sm text-indicative-strong">
                <Warning size={20} aria-hidden className="shrink-0" />{pendingRun.t.kind === "all" ? pendingRun.t.warning : null}
              </p>
            )}
            {pendingRun.d.warning && <p className="text-sm text-ink-2">{pendingRun.d.warning}</p>}
            <p className="text-sm font-medium text-danger">{pendingRun.d.irreversible ?? "This cannot be undone in bulk; each item would have to be reverted individually."}</p>
            {pendingRun.d.note && (
              <div>
                <label htmlFor={`${uid}-note`} className={labelCls}>{pendingRun.d.noteLabel ?? "Reviewer note"}{pendingRun.d.note === "required" ? " (required)" : ""}</label>
                <textarea id={`${uid}-note`} value={note} onChange={(e) => setNote(e.target.value)} rows={2} maxLength={1000}
                  required={pendingRun.d.note === "required"} minLength={pendingRun.d.noteMin} className={`${inputCls} mt-1`} />
                <p className="mt-1 text-xs text-ink-3">Saved with every item in this run.</p>
              </div>
            )}
            {pendingRun.d.attest && (
              <label className="flex items-start gap-2 text-sm text-ink-2">
                <input type="checkbox" checked={attested} onChange={(e) => setAttested(e.target.checked)} required className="mt-1 h-4 w-4 accent-accent" />
                {pendingRun.d.attest}
              </label>
            )}
            <div className="flex flex-wrap justify-end gap-2 border-t border-line pt-3">
              <button type="button" onClick={() => dialog.current?.close()} className={btn({ variant: "secondary", className: "tap" })}>Cancel</button>
              <button type="submit" disabled={!noteOk || !attestOk} className={btn({ variant: pendingRun.d.variant === "danger" ? "danger" : "primary", className: "tap" })}>
                {pendingRun.d.label} {count.toLocaleString("en-IN")}
              </button>
            </div>
          </form>
        )}
      </dialog>
    </div>
  );
}
