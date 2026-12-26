"use client";

import Link from "next/link";
import { useEffect, useOptimistic, useRef, useState, useTransition, type DragEvent } from "react";
import { CircleNotch, DotsSixVertical, Phone, WarningCircle } from "@/components/icons";
import { allowedTargets, checkTransition, STAGE_LABEL, type Stage } from "@/lib/crm/pipeline";
import type { Role } from "@/lib/auth";
import type { MoveResult } from "@/lib/crm/leads";
import { btn, inputCls, labelCls } from "@/components/ui";
import { PriorityBadge } from "./Badges";

/** A card as rendered: display strings are prepared on the server (no clock-dependent rendering on the client). */
export type KanbanCard = {
  id: number;
  name: string;
  phone: string | null;
  stage: Stage;
  priority: string;
  project: string | null;
  budget: string | null;
  source: string;
  assignee: string | null;
  lastInteraction: string | null;
  nextFollowUp: string | null;
  followUpOverdue: boolean;
  daysInStage: number | null;
};

type Move = { id: number; to: Stage };
type PendingConfirm = { card: KanbanCard; to: Stage } | null;

/**
 * Sales pipeline board (spec §6). Native HTML5 drag-and-drop plus a "Move to…" select on every card for keyboard and
 * touch users. A move is shown optimistically (useOptimistic) and persisted by `moveAction`, which re-validates the
 * transition and the stage the user saw (expectedFrom) inside a row lock. When the server rejects the move, the
 * optimistic state is dropped and the card returns to its column; the reason is announced.
 * Moves to Won or Lost ask for confirmation (Lost takes an optional reason).
 */
export function KanbanBoard({
  columns, cards, counts, role, moveAction,
}: {
  columns: Stage[];
  cards: KanbanCard[];
  counts: Record<string, number>;
  role: Role;
  moveAction: (id: number, from: string, to: string, reason?: string | null) => Promise<MoveResult>;
}) {
  const [optimistic, applyMove] = useOptimistic(cards, (state: KanbanCard[], m: Move) =>
    state.map((c) => (c.id === m.id ? { ...c, stage: m.to, daysInStage: 0 } : c)),
  );
  const [, startTransition] = useTransition();
  const [pending, setPending] = useState<Set<number>>(new Set());
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [dragging, setDragging] = useState<KanbanCard | null>(null);
  const [over, setOver] = useState<Stage | null>(null);
  const [confirm, setConfirm] = useState<PendingConfirm>(null);

  const move = (card: KanbanCard, to: Stage, reason?: string | null) => {
    if (card.stage === to || pending.has(card.id)) return;
    const check = checkTransition(card.stage, to, role);
    if (!check.ok) {
      setMessage({ ok: false, text: check.reason });
      return;
    }
    setPending((p) => new Set(p).add(card.id));
    setMessage(null);
    startTransition(async () => {
      applyMove({ id: card.id, to });
      let res: MoveResult;
      try {
        res = await moveAction(card.id, card.stage, to, reason ?? null);
      } catch {
        res = { ok: false, error: "The move could not be saved (network error). The card was put back." };
      }
      setPending((p) => {
        const n = new Set(p);
        n.delete(card.id);
        return n;
      });
      setMessage(res.ok
        ? { ok: true, text: `${card.name} moved to ${STAGE_LABEL[to]}.` }
        : { ok: false, text: `${card.name} was not moved: ${res.error}` });
    });
  };

  const request = (card: KanbanCard, to: Stage) => {
    if (to === "won" || to === "lost") setConfirm({ card, to });
    else move(card, to);
  };

  const onDragStart = (e: DragEvent, card: KanbanCard) => {
    e.dataTransfer.setData("text/plain", String(card.id));
    e.dataTransfer.effectAllowed = "move";
    setDragging(card);
  };
  const canDrop = (to: Stage) => !!dragging && dragging.stage !== to && checkTransition(dragging.stage, to, role).ok;
  const onDragOver = (e: DragEvent, to: Stage) => {
    if (!canDrop(to)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    if (over !== to) setOver(to);
  };
  const onDrop = (e: DragEvent, to: Stage) => {
    e.preventDefault();
    const card = dragging;
    setOver(null);
    setDragging(null);
    if (card && canDrop(to)) request(card, to);
  };

  const byStage = new Map<Stage, KanbanCard[]>(columns.map((s) => [s, []]));
  for (const c of optimistic) byStage.get(c.stage)?.push(c);

  return (
    <div className="space-y-3">
      <div role="status" aria-live="polite" className="min-h-6">
        {message && (
          <p className={`flex items-start gap-1.5 text-sm ${message.ok ? "text-verified" : "text-danger"}`} data-board-message>
            {!message.ok && <WarningCircle size={16} weight="fill" aria-hidden className="mt-0.5 shrink-0" />}
            {message.text}
          </p>
        )}
      </div>
      <div className="relative -mx-4 overflow-x-auto px-4 pb-3 md:mx-0 md:px-0" data-kanban>
        <ol className="flex snap-x snap-mandatory gap-3 md:snap-none" aria-label="Sales pipeline">
          {columns.map((stage) => {
            const list = byStage.get(stage) ?? [];
            const total = Math.max(counts[stage] ?? 0, list.length);
            const droppable = canDrop(stage);
            return (
              <li
                key={stage}
                data-stage={stage}
                aria-label={`${STAGE_LABEL[stage]}: ${total} lead${total === 1 ? "" : "s"}`}
                onDragOver={(e) => onDragOver(e, stage)}
                onDragLeave={() => over === stage && setOver(null)}
                onDrop={(e) => onDrop(e, stage)}
                className={`flex w-[280px] shrink-0 snap-start flex-col rounded-lg border bg-surface-2 transition-colors duration-150 ${
                  over === stage ? "border-accent bg-accent-soft/60" : droppable ? "border-dashed border-accent/60" : "border-line"
                } ${dragging && !droppable && dragging.stage !== stage ? "opacity-60" : ""}`}
              >
                <div className="flex items-center justify-between gap-2 border-b border-line px-3 py-2.5">
                  <h2 className="text-sm font-semibold text-ink">{STAGE_LABEL[stage]}</h2>
                  <span className="rounded-full bg-surface px-2 py-0.5 text-xs font-medium tabular-nums text-ink-2 ring-1 ring-inset ring-line">{total}</span>
                </div>
                <ul className="flex min-h-24 flex-1 flex-col gap-2 p-2">
                  {list.map((c) => (
                    <Card key={c.id} card={c} role={role} busy={pending.has(c.id)} onDragStart={onDragStart} onDragEnd={() => { setDragging(null); setOver(null); }} onMove={request} />
                  ))}
                  {list.length === 0 && <li className="px-2 py-6 text-center text-xs text-ink-3">No leads</li>}
                  {total > list.length && (
                    <li className="px-2 py-1 text-center text-xs text-ink-3">
                      Showing {list.length} of {total}.{" "}
                      <Link className="text-accent underline" href={`/admin/leads?segment=${stage === "new_lead" ? "new" : stage}`}>See all</Link>
                    </li>
                  )}
                </ul>
              </li>
            );
          })}
        </ol>
      </div>
      {confirm && (
        <ConfirmMove
          card={confirm.card}
          to={confirm.to}
          onCancel={() => setConfirm(null)}
          onConfirm={(reason) => {
            const c = confirm;
            setConfirm(null);
            move(c.card, c.to, reason);
          }}
        />
      )}
    </div>
  );
}

function Card({
  card, role, busy, onDragStart, onDragEnd, onMove,
}: {
  card: KanbanCard;
  role: Role;
  busy: boolean;
  onDragStart: (e: DragEvent, c: KanbanCard) => void;
  onDragEnd: () => void;
  onMove: (c: KanbanCard, to: Stage) => void;
}) {
  const targets = allowedTargets(card.stage, role);
  const selectId = `move-${card.id}`;
  return (
    <li
      data-lead={card.id}
      data-lead-stage={card.stage}
      draggable={!busy}
      onDragStart={(e) => onDragStart(e, card)}
      onDragEnd={onDragEnd}
      aria-busy={busy || undefined}
      className={`group rounded-md border border-line bg-surface p-3 shadow-xs transition-shadow duration-150 hover:shadow-sm ${busy ? "opacity-70" : "cursor-grab active:cursor-grabbing"}`}
    >
      <div className="flex items-start gap-1.5">
        <DotsSixVertical size={16} aria-hidden className="mt-0.5 shrink-0 text-ink-3" />
        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-2">
            <Link href={`/admin/leads/${card.id}`} className="wrap-anywhere text-sm font-semibold text-ink hover:text-accent hover:underline" draggable={false}>
              {card.name}
            </Link>
            {busy ? <CircleNotch size={16} aria-label="Saving" className="shrink-0 animate-spin text-accent" /> : <span className="text-[11px] tabular-nums text-ink-3">#{card.id}</span>}
          </div>
          {card.phone && (
            <a href={`tel:${card.phone}`} className="mt-0.5 inline-flex items-center gap-1 text-xs tabular-nums text-ink-2 hover:text-accent" draggable={false}>
              <Phone size={12} aria-hidden />{card.phone}
            </a>
          )}
          <p className="mt-1 truncate text-xs text-ink-2" title={card.project ?? undefined}>{card.project ?? "General enquiry"}</p>
          <dl className="mt-2 grid grid-cols-2 gap-x-2 gap-y-1 text-[11px] leading-tight">
            <div><dt className="text-ink-3">Budget</dt><dd className="text-ink">{card.budget ?? "–"}</dd></div>
            <div><dt className="text-ink-3">Source</dt><dd className="truncate text-ink">{card.source}</dd></div>
            <div><dt className="text-ink-3">Agent</dt><dd className="truncate text-ink">{card.assignee ?? "Unassigned"}</dd></div>
            <div><dt className="text-ink-3">In stage</dt><dd className="tabular-nums text-ink">{card.daysInStage == null ? "–" : `${card.daysInStage} d`}</dd></div>
            <div className="col-span-2"><dt className="text-ink-3">Last interaction</dt><dd className="text-ink">{card.lastInteraction ?? "None yet"}</dd></div>
            {card.nextFollowUp && (
              <div className="col-span-2">
                <dt className="text-ink-3">Next follow-up</dt>
                <dd className={card.followUpOverdue ? "font-semibold text-danger" : "text-ink"}>{card.followUpOverdue ? `Overdue · ${card.nextFollowUp}` : card.nextFollowUp}</dd>
              </div>
            )}
          </dl>
          <div className="mt-2 flex flex-wrap items-center gap-1"><PriorityBadge priority={card.priority} /></div>
          {targets.length > 0 && (
            <div className="mt-2">
              <label htmlFor={selectId} className="sr-only">Move lead #{card.id} to</label>
              <select
                id={selectId}
                value=""
                disabled={busy}
                onChange={(e) => {
                  const to = e.target.value as Stage;
                  e.target.value = "";
                  if (to) onMove(card, to);
                }}
                className={`${inputCls} h-8 py-0 text-xs`}
              >
                <option value="">Move to…</option>
                {targets.map((t) => <option key={t} value={t}>{STAGE_LABEL[t]}</option>)}
              </select>
            </div>
          )}
        </div>
      </div>
    </li>
  );
}

function ConfirmMove({ card, to, onCancel, onConfirm }: { card: KanbanCard; to: Stage; onCancel: () => void; onConfirm: (reason: string | null) => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [reason, setReason] = useState("");
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    return () => d?.close();
  }, []);
  const title = to === "won" ? "Mark this lead as won?" : "Mark this lead as lost?";
  return (
    <dialog
      ref={ref}
      aria-labelledby="move-confirm-title"
      onCancel={(e) => { e.preventDefault(); onCancel(); }}
      className="w-[min(92vw,420px)] rounded-lg border border-line bg-surface p-0 text-ink shadow-lg backdrop:bg-ink/40"
    >
      <form
        method="dialog"
        className="space-y-4 p-5"
        onSubmit={(e) => { e.preventDefault(); onConfirm(reason.trim() || null); }}
      >
        <h2 id="move-confirm-title" className="font-display text-lg font-semibold">{title}</h2>
        <p className="text-sm text-ink-2">
          {card.name} (#{card.id}) moves to <strong>{STAGE_LABEL[to]}</strong>. {reopenNote(to)}
        </p>
        {to === "lost" && (
          <div>
            <label htmlFor="lost-reason" className={labelCls}>Reason (optional)</label>
            <input id="lost-reason" value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} className={`${inputCls} mt-1`} placeholder="e.g. Bought elsewhere, budget mismatch" />
          </div>
        )}
        <div className="flex justify-end gap-2">
          <button type="button" className={btn({ variant: "ghost", size: "sm" })} onClick={onCancel}>Cancel</button>
          <button type="submit" className={btn({ variant: to === "lost" ? "danger" : "primary", size: "sm" })} autoFocus>
            {to === "won" ? "Mark as won" : "Mark as lost"}
          </button>
        </div>
      </form>
    </dialog>
  );
}

const reopenNote = (to: Stage) => (to === "won" || to === "lost" ? "Only an administrator can reopen it afterwards." : "");
