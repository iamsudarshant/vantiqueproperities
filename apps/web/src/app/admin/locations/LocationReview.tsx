"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { PinEditor } from "@/components/admin/PinEditor";
import type { PinEditorData } from "@/lib/pin-editor";
import { Badge, type BadgeTone } from "@/components/admin/Page";
import { FormMessage } from "@/components/admin/Field";
import {
  ArrowSquareOut, Check, CheckCircle, Checks, Crosshair, MapPin, MapTrifold, Warning, X,
} from "@/components/icons";
import { btn, EmptyState, StatusChip } from "@/components/ui";
import { BulkBar, BulkProvider, RowSelect } from "@/components/admin/BulkBar";
import { bulkApproveAction, bulkCandidatesAction, reviewCandidateAction } from "./actions";

export type CandidateRow = {
  id: number; projectId: number; projectName: string; projectSlug: string; reraIds: string; district: string | null; taluka: string | null;
  pincode: string | null; status: string; lat: number; lng: number; score: number; sourceRef: string | null;
  osmName: string; postcodeMatch: boolean | null; candidatesForKey: number;
  /** The project's current saved location (if any) and its status. */
  saved: { lat: number; lng: number } | null;
  locationStatus: string;
};

const HIGH = 0.85;

function scoreBand(score: number): { tone: BadgeTone; label: string } {
  if (score >= HIGH) return { tone: "verified", label: "High match" };
  if (score >= 0.7) return { tone: "indicative", label: "Medium match" };
  return { tone: "danger", label: "Low match" };
}

export function LocationReview({
  rows, isAdmin, highCount, filtered, bulk, pins,
}: {
  rows: CandidateRow[]; isAdmin: boolean; highCount: number; filtered?: boolean;
  /** Pin editor data per project id. */
  pins: Record<number, PinEditorData>;
  /** Matching counts and the exact filter params, for "all matching current filter". */
  bulk?: { total: number; approvable: number; filter: Record<string, string> };
}) {
  const [hidden, setHidden] = useState<Set<number>>(() => new Set());
  const [selectedId, setSelectedId] = useState<number | null>(rows[0]?.id ?? null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [pending, start] = useTransition();

  // Reviewed cards leave the pending list straight away (the server refresh also drops them).
  const list = rows.filter((r) => !hidden.has(r.id));
  const selected = list.find((r) => r.id === selectedId) ?? list[0] ?? null;

  const act = (r: CandidateRow, decision: "approve" | "reject") => {
    setBusy(`${r.id}:${decision}`);
    start(async () => {
      const res = await reviewCandidateAction(r.id, decision);
      setBusy(null);
      if (res.ok) {
        setHidden((h) => new Set(h).add(r.id));
        setMsg({
          ok: true,
          text: decision === "approve"
            ? `Approved ${r.projectName}. It now shows on the public map as “location indicative”.`
            : `Rejected the candidate for ${r.projectName}.`,
        });
      } else setMsg({ ok: false, text: res.message ?? "Action failed." });
    });
  };

  const bulkHigh = () => {
    if (!window.confirm(`Approve ${highCount} high-confidence OSM matches? They will appear on the public map as “location indicative”.`)) return;
    setBusy("bulk");
    start(async () => {
      const res = await bulkApproveAction(HIGH);
      setBusy(null);
      setMsg({ ok: res.ok, text: res.message ?? (res.ok ? "Done." : "Action failed.") });
    });
  };

  return (
    <BulkProvider pageIds={list.map((r) => r.id)}>
    <div className="space-y-3">
      {bulk && (
        <BulkBar
          action={bulkCandidatesAction}
          noun="candidates"
          total={bulk.total}
          filter={bulk.filter}
          decisions={[
            {
              decision: "approve", label: "Approve", past: "Approved", variant: "primary", allowAll: isAdmin, total: bulk.approvable,
              allNote: "“All matching” only includes candidates whose project location is still pending and that are the project's only pending candidate; competing candidates stay for manual review.",
              irreversible: "Approved pins appear on the public map as “location indicative”. Undoing means clearing each location on its project page.",
            },
            { decision: "reject", label: "Reject", past: "Rejected", variant: "danger", allowAll: isAdmin, irreversible: "Rejected candidates leave the queue; they are not re-proposed by later runs." },
          ]}
        />
      )}
      {isAdmin && highCount > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-surface p-3 text-sm">
          <p className="text-ink-2">
            <span className="font-semibold tabular-nums text-ink">{highCount.toLocaleString("en-IN")}</span> high-confidence candidate{highCount === 1 ? "" : "s"}{" "}
            (score ≥ {HIGH}, only one candidate for the project).
          </p>
          <button type="button" disabled={pending} onClick={bulkHigh} className={btn({ variant: "secondary", size: "sm" })}>
            <Checks size={16} aria-hidden />
            {busy === "bulk" ? "Approving…" : "Approve all high-confidence"}
          </button>
        </div>
      )}

      <FormMessage ok={msg?.ok} message={msg?.text} />

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(360px,440px)]">
        {/* Map first on small screens so the preview is visible without scrolling past every card. */}
        <div className="order-first lg:order-last lg:sticky lg:top-20 lg:self-start">
          {selected ? (
            <div className="space-y-2 rounded-lg border border-line bg-surface p-3 lg:max-h-[calc(100dvh-7rem)] lg:overflow-y-auto">
              <p className="flex items-center gap-1.5 text-xs text-ink-2">
                <MapPin size={16} aria-hidden className="shrink-0 text-ink-3" />
                <span className="truncate">Previewing <span className="font-medium text-ink">{selected.projectName}</span>: the candidate is shown as an unsaved pin</span>
                <span className="ml-auto shrink-0 font-mono tabular-nums">{selected.lat.toFixed(5)}, {selected.lng.toFixed(5)}</span>
              </p>
              {/* Approve/Reject keep the OSM candidate as "indicative"; placing a pin here saves a verified manual location. */}
              <PinEditor
                key={selected.id}
                projectId={selected.projectId}
                projectName={selected.projectName}
                saved={selected.saved}
                status={selected.locationStatus}
                candidate={{ lat: selected.lat, lng: selected.lng, label: selected.osmName }}
                stacked
                mapClassName="h-64 sm:h-80"
                {...(pins[selected.projectId] ?? { badge: { ini: "", logo: null }, reraAddress: null, reraFiled: null, defaultEvidence: "Pinned on map" })}
              />
            </div>
          ) : (
            <p className="rounded-lg border border-line bg-surface p-4 text-sm text-ink-3">Select a candidate to preview it.</p>
          )}
        </div>

        <div className="min-w-0">
          {list.length === 0 ? (
            <EmptyState icon={CheckCircle} title="No pending location candidates">
              {filtered ? "Nothing matches these filters. Try a lower minimum score or all statuses." : "Every OSM candidate has been reviewed."}
            </EmptyState>
          ) : (
            <ul className="space-y-3" aria-label="Pending candidates">
              {list.map((r) => {
                const band = scoreBand(r.score);
                const isSel = selected?.id === r.id;
                return (
                  <li
                    key={r.id}
                    data-candidate={r.id}
                    onClick={() => setSelectedId(r.id)}
                    className={`rounded-lg border bg-surface p-4 text-sm transition-colors duration-150 ${isSel ? "border-accent ring-2 ring-accent/20" : "border-line hover:border-line-strong"}`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="flex min-w-0 items-start gap-1">
                      {bulk && <span className="-ml-2 -mt-2" onClick={(e) => e.stopPropagation()}><RowSelect id={r.id} label={r.projectName} /></span>}
                      <div className="min-w-0">
                        <h3 className="wrap-anywhere text-base font-semibold text-ink">{r.projectName}</h3>
                        <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-2">
                          <span className="font-mono">{r.reraIds || "No RERA ID"}</span>
                          <span aria-hidden>·</span>
                          <span>{[r.taluka, r.district].filter(Boolean).join(", ") || "Area unavailable"}</span>
                          <span aria-hidden>·</span>
                          <span className="tabular-nums">{r.pincode ?? "No pincode"}</span>
                          <StatusChip status={r.status} />
                        </p>
                      </div>
                      </div>
                      <Badge tone={band.tone} title="Name-match score from 0 to 1">
                        {band.label} <span className="tabular-nums">{r.score.toFixed(2)}</span>
                      </Badge>
                    </div>

                    <dl className="mt-3 grid gap-x-4 gap-y-2 rounded-md bg-surface-2 p-3 text-xs sm:grid-cols-3">
                      <div className="min-w-0">
                        <dt className="font-semibold uppercase tracking-wide text-ink-2">OSM name</dt>
                        <dd className="wrap-anywhere mt-0.5 font-medium text-ink">{r.osmName || "Unavailable"}</dd>
                      </div>
                      <div>
                        <dt className="font-semibold uppercase tracking-wide text-ink-2">Postcode</dt>
                        <dd className="mt-0.5 flex items-center gap-1">
                          {r.postcodeMatch === true ? (
                            <><CheckCircle size={16} weight="fill" aria-hidden className="text-verified" /><span className="text-verified">Matches</span></>
                          ) : r.postcodeMatch === false ? (
                            <><Warning size={16} weight="fill" aria-hidden className="text-indicative" /><span className="text-indicative">Differs</span></>
                          ) : (
                            <span className="text-ink-3">Not tagged in OSM</span>
                          )}
                        </dd>
                      </div>
                      <div>
                        <dt className="font-semibold uppercase tracking-wide text-ink-2">Same-name features</dt>
                        <dd className={`mt-0.5 flex items-center gap-1 tabular-nums ${r.candidatesForKey > 1 ? "text-indicative" : "text-ink"}`}>
                          {r.candidatesForKey > 1 && <Warning size={16} weight="fill" aria-hidden />}
                          {r.candidatesForKey}{r.candidatesForKey > 1 ? " (ambiguous)" : ""}
                        </dd>
                      </div>
                    </dl>

                    <div className="mt-3 flex flex-wrap items-center gap-2" onClick={(e) => e.stopPropagation()}>
                      <button type="button" disabled={pending} onClick={() => act(r, "approve")} className={btn({ variant: "primary", size: "sm" })}>
                        <Check size={16} aria-hidden />
                        {busy === `${r.id}:approve` ? "Approving…" : "Approve"}
                      </button>
                      <button type="button" disabled={pending} onClick={() => act(r, "reject")} className={btn({ variant: "secondary", size: "sm" })}>
                        <X size={16} aria-hidden />
                        {busy === `${r.id}:reject` ? "Rejecting…" : "Reject"}
                      </button>
                      <button
                        type="button"
                        aria-pressed={isSel}
                        onClick={() => setSelectedId(r.id)}
                        className={btn({ variant: "ghost", size: "sm" })}
                      >
                        <MapTrifold size={16} weight={isSel ? "fill" : "regular"} aria-hidden />
                        Preview<span className="sr-only"> {r.projectName} on the map</span>
                      </button>
                      <span className="ml-auto flex flex-wrap items-center gap-3 text-xs">
                        {r.sourceRef && (
                          <a href={r.sourceRef} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-medium text-accent underline">
                            View on OSM
                            <ArrowSquareOut size={16} aria-hidden />
                            <span className="sr-only">(opens in a new tab)</span>
                          </a>
                        )}
                        <Link href={`/admin/projects/${r.projectId}`} className="inline-flex items-center gap-1 font-medium text-accent underline">
                          <Crosshair size={16} aria-hidden />
                          Place manually
                        </Link>
                      </span>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </div>
    </BulkProvider>
  );
}
