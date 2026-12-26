"use client";

import { useRouter } from "next/navigation";
import { useId, useState, useTransition, type FormEvent, type ReactNode } from "react";
import type { ManualChecks } from "@/lib/dd/manual-checks";
import { scrub } from "@/lib/dd/source-record";
import {
  addFindingAction, recomputeRiskAction, recordChargesAction, recordCourtSearchAction, reviewCaseAction, reviewFindingAction, type ManualActionResult,
} from "@/lib/dd/manual-actions";
import { ArrowsClockwise, Check, CheckCircle, CircleDashed, X } from "../icons";
import { btn, inputCls, labelCls } from "../ui";
import { Field, FormMessage, hintId, RequiredMark, RequiredNote } from "./Field";
import { Badge, type BadgeTone } from "./Page";

const COURT_SOURCES = ["eCourts", "Bombay High Court", "NCLT", "Consumer forums"] as const;
const VERDICT_TONE: Record<string, BadgeTone> = { BUY: "verified", "BUY WITH CAUTION": "indicative", HOLD: "info", "DO NOT BUY": "danger" };
const today = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);

type Run = (fn: () => Promise<ManualActionResult>) => void;

function useAction(): [boolean, ManualActionResult | null, Run] {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [res, setRes] = useState<ManualActionResult | null>(null);
  const run: Run = (fn) => start(async () => {
    const r = await fn();
    setRes(r);
    if (r.ok) router.refresh();
  });
  return [pending, res, run];
}

function Err({ id, msg }: { id: string; msg?: string }) {
  return msg ? <p id={`${id}-err`} className="mt-1 text-xs text-danger">{msg}</p> : null;
}
const inv = (id: string, msg?: string) => (msg ? { "aria-invalid": true as const, "aria-describedby": `${id}-err` } : {});

function Card({ title, description, children }: { title: string; description?: ReactNode; children: ReactNode }) {
  return (
    <div className="rounded-lg border border-line bg-surface p-4 shadow-xs">
      <h3 className="font-display text-[17px] font-semibold text-ink">{title}</h3>
      {description && <p className="mt-0.5 text-sm text-ink-2">{description}</p>}
      <div className="mt-3">{children}</div>
    </div>
  );
}

function Outcome({ res }: { res: ManualActionResult | null }) {
  return (
    <>
      <FormMessage ok={res?.ok} message={res?.message} />
      {res?.ok && res.risk && (
        <div className="mt-2 rounded-md bg-surface-2 p-3 text-sm" data-new-verdict={res.risk.verdict}>
          <p className="flex flex-wrap items-center gap-2">New verdict <Badge tone={VERDICT_TONE[res.risk.verdict] ?? "neutral"}>{res.risk.verdict}</Badge></p>
          <ul className="mt-1 list-disc pl-5 text-ink-2">{res.risk.reasons.map((r, i) => <li key={i}>{scrub(r)}</li>)}</ul>
        </div>
      )}
    </>
  );
}

/* ------------------------------------------------------------------ current verdict */

function Verdict({ data, reraId }: { data: ManualChecks; reraId: string }) {
  const [pending, res, run] = useAction();
  const r = data.risk;
  const court = data.courtSearches.some((c) => c.reviewStatus === "accepted");
  return (
    <div className="rounded-lg border border-line border-l-4 border-l-accent bg-surface p-4 shadow-xs">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.08em] text-ink-2">Current verdict (team only)</p>
          {r ? (
            <p className="mt-1 flex flex-wrap items-center gap-2" data-current-verdict={r.verdict}>
              <Badge tone={VERDICT_TONE[r.verdict] ?? "neutral"}>{r.verdict}</Badge>
              <span className="text-sm text-ink-2">score <span className="tabular-nums">{r.score}</span> ({r.band}) · coverage <span className="tabular-nums">{Math.round(r.coverage * 100)}%</span> · v{r.version}</span>
            </p>
          ) : <p className="mt-1 text-sm text-ink-2">Not assessed yet.</p>}
        </div>
        <button type="button" disabled={pending} onClick={() => run(() => recomputeRiskAction(reraId))} className={btn({ variant: "secondary", size: "sm" })}>
          <ArrowsClockwise size={16} aria-hidden />{pending ? "Recomputing…" : "Recompute risk"}
        </button>
      </div>
      {r && <ul className="mt-2 list-disc space-y-0.5 pl-5 text-sm text-ink" data-verdict-reasons>{r.reasons.map((x, i) => <li key={i}>{scrub(x)}</li>)}</ul>}
      <ul className="mt-3 flex flex-wrap gap-2 text-sm" aria-label="Checks required before BUY">
        <li className="inline-flex items-center gap-1.5">{r?.chargesKnown ? <CheckCircle size={16} weight="fill" aria-hidden className="text-verified" /> : <CircleDashed size={16} aria-hidden className="text-ink-3" />}MCA charges {r?.chargesKnown ? "captured" : "not captured"}</li>
        <li className="inline-flex items-center gap-1.5">{court ? <CheckCircle size={16} weight="fill" aria-hidden className="text-verified" /> : <CircleDashed size={16} aria-hidden className="text-ink-3" />}Court-record search {court ? "recorded" : "not recorded"}</li>
      </ul>
      <div className="mt-2"><Outcome res={res} /></div>
    </div>
  );
}

/* ------------------------------------------------------------------ forms */

function CourtSearchForm({ reraId }: { reraId: string }) {
  const uid = useId();
  const [pending, res, run] = useAction();
  const [result, setResult] = useState<"none" | "found">("none");
  const e = res?.errors ?? {};
  const submit = (ev: FormEvent<HTMLFormElement>) => {
    ev.preventDefault();
    const fd = new FormData(ev.currentTarget);
    run(() => recordCourtSearchAction(reraId, {
      sources: fd.getAll("sources").map(String), searchedOn: String(fd.get("searchedOn") ?? ""), result, cases: String(fd.get("cases") ?? ""),
      sourceUrl: String(fd.get("sourceUrl") ?? ""), sourceName: String(fd.get("sourceName") ?? ""), note: String(fd.get("note") ?? ""),
    }));
  };
  return (
    <Card title="Record a court-record search" description="Needed before the verdict can reach BUY. Search the promoter and project names; record what you found.">
      <form onSubmit={submit} className="space-y-3" aria-label="Court-record search">
        <fieldset aria-describedby={e.sources ? `${uid}-src-err` : undefined}>
          <legend className={`${labelCls} flex items-baseline gap-1`}>Sources searched <RequiredMark /></legend>
          <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
            {COURT_SOURCES.map((s) => (
              <label key={s} className="tap inline-flex items-center gap-2 text-sm text-ink"><input type="checkbox" name="sources" value={s} defaultChecked={s !== "Consumer forums"} className="h-4 w-4 accent-accent" />{s}</label>
            ))}
          </div>
          <Err id={`${uid}-src`} msg={e.sources} />
        </fieldset>
        <Field id={`${uid}-d`} label="Date searched" required>
          <input id={`${uid}-d`} name="searchedOn" type="date" required defaultValue={today()} max={today()} className={inputCls} {...inv(`${uid}-d`, e.searchedOn)} />
          <Err id={`${uid}-d`} msg={e.searchedOn} />
        </Field>
        <fieldset>
          <legend className={labelCls}>Result</legend>
          <div className="mt-1 flex flex-wrap gap-x-4">
            <label className="tap inline-flex items-center gap-2 text-sm"><input type="radio" name="result" checked={result === "none"} onChange={() => setResult("none")} className="h-4 w-4 accent-accent" />No cases found</label>
            <label className="tap inline-flex items-center gap-2 text-sm"><input type="radio" name="result" checked={result === "found"} onChange={() => setResult("found")} className="h-4 w-4 accent-accent" />Cases found</label>
          </div>
        </fieldset>
        {result === "found" && (
          <Field id={`${uid}-c`} label="Cases found (one per line)" required hint="Forum, case number, parties and status as shown on the record.">
            <textarea id={`${uid}-c`} name="cases" rows={4} maxLength={4000} className={inputCls} aria-describedby={hintId(`${uid}-c`)} {...inv(`${uid}-c`, e.cases)} />
            <Err id={`${uid}-c`} msg={e.cases} />
          </Field>
        )}
        <Field id={`${uid}-u`} label="Source URL" hint="The search page or result you relied on. A URL or a source name is required.">
          <input id={`${uid}-u`} name="sourceUrl" type="url" inputMode="url" maxLength={1000} placeholder="https://services.ecourts.gov.in/…" className={inputCls} aria-describedby={hintId(`${uid}-u`)} {...inv(`${uid}-u`, e.sourceUrl)} />
          <Err id={`${uid}-u`} msg={e.sourceUrl} />
        </Field>
        <Field id={`${uid}-n`} label="Source name">
          <input id={`${uid}-n`} name="sourceName" maxLength={200} placeholder="eCourts case status search" className={inputCls} {...inv(`${uid}-n`, e.sourceName)} />
          <Err id={`${uid}-n`} msg={e.sourceName} />
        </Field>
        <Field id={`${uid}-x`} label="Note">
          <input id={`${uid}-x`} name="note" maxLength={1000} className={inputCls} />
        </Field>
        <RequiredNote />
        <button type="submit" disabled={pending} className={btn({ variant: "primary" })}>{pending ? "Saving…" : "Record court search"}</button>
        <Outcome res={res} />
      </form>
    </Card>
  );
}

function ChargesForm({ reraId, cin, hasPromoter }: { reraId: string; cin: string | null; hasPromoter: boolean }) {
  const uid = useId();
  const [pending, res, run] = useAction();
  const e = res?.errors ?? {};
  const submit = (ev: FormEvent<HTMLFormElement>) => {
    ev.preventDefault();
    const fd = new FormData(ev.currentTarget);
    run(() => recordChargesAction(reraId, {
      openCount: String(fd.get("openCount") ?? ""), cin: String(fd.get("cin") ?? ""), checkedOn: String(fd.get("checkedOn") ?? ""),
      sourceName: String(fd.get("sourceName") ?? ""), sourceUrl: String(fd.get("sourceUrl") ?? ""),
    }));
  };
  return (
    <Card title="Record MCA open charges" description="From the MCA index of charges for the promoter company. Replaces the previous manual snapshot (kept in the audit log).">
      {!hasPromoter ? <p className="text-sm text-ink-2">This registration has no linked promoter company yet; link it in Promoters first.</p> : (
        <form onSubmit={submit} className="space-y-3" aria-label="MCA charges">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field id={`${uid}-o`} label="Open charges" required>
              <input id={`${uid}-o`} name="openCount" type="number" inputMode="numeric" min={0} max={500} step={1} required defaultValue={0} className={`${inputCls} tabular-nums`} {...inv(`${uid}-o`, e.openCount)} />
              <Err id={`${uid}-o`} msg={e.openCount} />
            </Field>
            <Field id={`${uid}-d`} label="Date checked" required>
              <input id={`${uid}-d`} name="checkedOn" type="date" required defaultValue={today()} max={today()} className={inputCls} {...inv(`${uid}-d`, e.checkedOn)} />
              <Err id={`${uid}-d`} msg={e.checkedOn} />
            </Field>
          </div>
          <Field id={`${uid}-c`} label="CIN / LLPIN" required>
            <input id={`${uid}-c`} name="cin" required maxLength={21} defaultValue={cin ?? ""} autoCapitalize="characters" className={`${inputCls} font-mono`} {...inv(`${uid}-c`, e.cin)} />
            <Err id={`${uid}-c`} msg={e.cin} />
          </Field>
          <Field id={`${uid}-n`} label="Source" required>
            <input id={`${uid}-n`} name="sourceName" required maxLength={200} defaultValue="MCA V3 portal, index of charges" className={inputCls} {...inv(`${uid}-n`, e.sourceName)} />
            <Err id={`${uid}-n`} msg={e.sourceName} />
          </Field>
          <Field id={`${uid}-u`} label="Source URL">
            <input id={`${uid}-u`} name="sourceUrl" type="url" inputMode="url" maxLength={1000} placeholder="https://www.mca.gov.in/…" className={inputCls} {...inv(`${uid}-u`, e.sourceUrl)} />
            <Err id={`${uid}-u`} msg={e.sourceUrl} />
          </Field>
          <RequiredNote />
          <button type="submit" disabled={pending} className={btn({ variant: "primary" })}>{pending ? "Saving…" : "Record MCA charges"}</button>
          <Outcome res={res} />
        </form>
      )}
    </Card>
  );
}

function FindingForm({ reraId }: { reraId: string }) {
  const uid = useId();
  const [pending, res, run] = useAction();
  const e = res?.errors ?? {};
  const submit = (ev: FormEvent<HTMLFormElement>) => {
    ev.preventDefault();
    const form = ev.currentTarget;
    const fd = new FormData(form);
    run(() => addFindingAction(reraId, {
      findingType: String(fd.get("findingType")), nature: String(fd.get("nature")), severity: String(fd.get("severity")), adverse: fd.get("adverse") === "on",
      title: String(fd.get("title") ?? ""), detail: String(fd.get("detail") ?? ""), sourceUrl: String(fd.get("sourceUrl") ?? ""), sourceName: String(fd.get("sourceName") ?? ""),
      foundOn: String(fd.get("foundOn") ?? ""),
    }));
  };
  const sel = `${inputCls} tap`;
  return (
    <Card title="Add a research finding" description="Starts as pending review. Established + adverse findings are deal-breakers once accepted; allegations are never presented as facts.">
      <form onSubmit={submit} className="space-y-3" aria-label="Research finding">
        <div className="grid gap-3 sm:grid-cols-3">
          <Field id={`${uid}-t`} label="Type" required>
            <select id={`${uid}-t`} name="findingType" className={sel} defaultValue="court_case">
              <option value="court_case">Court case</option><option value="insolvency">Insolvency</option><option value="charge">Charge / loan</option>
              <option value="regulatory">Regulatory action</option><option value="news">News report</option><option value="other">Other</option>
            </select>
          </Field>
          <Field id={`${uid}-na`} label="Nature" required>
            <select id={`${uid}-na`} name="nature" className={sel} defaultValue="allegation">
              <option value="allegation">Allegation</option><option value="pending">Pending</option><option value="established">Established</option><option value="informational">Informational</option>
            </select>
          </Field>
          <Field id={`${uid}-s`} label="Severity" required>
            <select id={`${uid}-s`} name="severity" className={sel} defaultValue="medium">
              <option value="info">Info</option><option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option><option value="critical">Critical</option>
            </select>
          </Field>
        </div>
        <label className="tap inline-flex items-center gap-2 text-sm text-ink"><input type="checkbox" name="adverse" className="h-4 w-4 accent-accent" />Adverse to the promoter or project</label>
        <Field id={`${uid}-ti`} label="Title" required>
          <input id={`${uid}-ti`} name="title" required minLength={5} maxLength={400} className={inputCls} {...inv(`${uid}-ti`, e.title)} />
          <Err id={`${uid}-ti`} msg={e.title} />
        </Field>
        <Field id={`${uid}-de`} label="Detail">
          <textarea id={`${uid}-de`} name="detail" rows={3} maxLength={4000} className={inputCls} />
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field id={`${uid}-u`} label="Source URL" required>
            <input id={`${uid}-u`} name="sourceUrl" type="url" inputMode="url" required maxLength={1000} className={inputCls} {...inv(`${uid}-u`, e.sourceUrl)} />
            <Err id={`${uid}-u`} msg={e.sourceUrl} />
          </Field>
          <Field id={`${uid}-n`} label="Source name" required>
            <input id={`${uid}-n`} name="sourceName" required maxLength={200} className={inputCls} {...inv(`${uid}-n`, e.sourceName)} />
            <Err id={`${uid}-n`} msg={e.sourceName} />
          </Field>
        </div>
        <Field id={`${uid}-d`} label="Date found" required>
          <input id={`${uid}-d`} name="foundOn" type="date" required defaultValue={today()} max={today()} className={inputCls} {...inv(`${uid}-d`, e.foundOn)} />
          <Err id={`${uid}-d`} msg={e.foundOn} />
        </Field>
        <RequiredNote />
        <button type="submit" disabled={pending} className={btn({ variant: "primary" })}>{pending ? "Saving…" : "Add finding"}</button>
        <Outcome res={res} />
      </form>
    </Card>
  );
}

/* ------------------------------------------------------------------ review */

function ReviewButtons({ onReview, label }: { onReview: (d: "accepted" | "rejected", note: string) => void; label: string }) {
  const uid = useId();
  const [rejecting, setRejecting] = useState(false);
  const [note, setNote] = useState("");
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <button type="button" onClick={() => onReview("accepted", "")} className={btn({ variant: "secondary", size: "sm" })} aria-label={`Accept ${label}`}><Check size={16} aria-hidden />Accept</button>
      {!rejecting ? (
        <button type="button" onClick={() => setRejecting(true)} className={btn({ variant: "danger", size: "sm" })} aria-label={`Reject ${label}`}><X size={16} aria-hidden />Reject</button>
      ) : (
        <form className="flex flex-wrap items-center gap-1.5" onSubmit={(e) => { e.preventDefault(); if (note.trim()) onReview("rejected", note); }}>
          <label htmlFor={`${uid}-n`} className="sr-only">Why is {label} rejected?</label>
          <input id={`${uid}-n`} value={note} onChange={(e) => setNote(e.target.value)} required maxLength={1000} placeholder="Why rejected?" className={`${inputCls} h-8 w-44 py-1`} />
          <button type="submit" className={btn({ variant: "danger", size: "sm" })} disabled={!note.trim()}>Reject</button>
          <button type="button" className={btn({ variant: "ghost", size: "sm" })} onClick={() => setRejecting(false)}>Cancel</button>
        </form>
      )}
    </div>
  );
}

const FORUM: Record<string, string> = {
  maharera_complaint: "MahaRERA complaint", maharera_appeal: "Appeal (Appellate Tribunal)", ecourts_district: "District / civil court", high_court: "Bombay High Court", nclt: "NCLT", ibbi: "IBBI", consumer_commission: "Consumer commission",
};

function ReviewLists({ data, reraId }: { data: ManualChecks; reraId: string }) {
  const [pending, res, run] = useAction();
  const pendingFindings = data.findings.filter((f) => f.reviewStatus === "pending");
  return (
    <Card title="Pending review" description="Complaints, appeals, court cases and findings stay off the public page until accepted here.">
      <Outcome res={res} />
      <h4 className="mt-2 text-sm font-semibold text-ink">Research findings ({pendingFindings.length})</h4>
      {pendingFindings.length ? (
        <ul className="mt-1 divide-y divide-line">
          {pendingFindings.map((f) => (
            <li key={f.id} className="flex flex-wrap items-start justify-between gap-2 py-2 text-sm" data-finding-id={f.id}>
              <div className="min-w-0">
                <p className="text-ink">{f.title}</p>
                <p className="text-xs text-ink-3">{f.nature} · severity {f.severity}{f.adverse ? " · adverse" : ""} · {f.sourceUrl ? <a href={f.sourceUrl} target="_blank" rel="noopener nofollow" className="underline">{f.sourceName}</a> : f.sourceName}</p>
              </div>
              <ReviewButtons label={`finding ${f.id}`} onReview={(d, note) => !pending && run(() => reviewFindingAction(reraId, { id: f.id, decision: d, note }))} />
            </li>
          ))}
        </ul>
      ) : <p className="mt-1 text-sm text-ink-2">None pending.</p>}
      <h4 className="mt-4 text-sm font-semibold text-ink">Complaints, appeals and court cases ({data.pendingCases.length})</h4>
      {data.pendingCases.length ? (
        <ul className="mt-1 max-h-[32rem] divide-y divide-line overflow-y-auto">
          {data.pendingCases.map((c) => (
            <li key={c.id} className="flex flex-wrap items-start justify-between gap-2 py-2 text-sm" data-case-id={c.id}>
              <div className="min-w-0">
                <p className="text-ink">{FORUM[c.forum] ?? c.forum} · <span className="font-mono text-xs">{c.caseNo}</span>{c.status ? ` · ${c.status}` : ""}</p>
                <p className="wrap-anywhere text-xs text-ink-3">
                  {scrub([c.date, c.parties, c.summary].filter(Boolean).join(" · "))}
                  {c.sourceFileId != null && <> · <a href={`/admin/source-files/${c.sourceFileId}`} className="underline">MahaRERA assessment record #{c.sourceFileId}</a></>}
                  {c.sourceUrl && <> · <a href={c.sourceUrl} target="_blank" rel="noopener nofollow" className="underline">source</a></>}
                </p>
              </div>
              <ReviewButtons label={`case ${c.caseNo}`} onReview={(d, note) => !pending && run(() => reviewCaseAction(reraId, { id: c.id, decision: d, note }))} />
            </li>
          ))}
        </ul>
      ) : <p className="mt-1 text-sm text-ink-2">None pending.</p>}
    </Card>
  );
}

/** Team-only "Manual checks" panel for one registration. */
export function ManualChecksPanel({ data }: { data: ManualChecks }) {
  const reraId = data.reg.reraId;
  return (
    <div className="space-y-4" data-manual-checks={reraId}>
      <Verdict data={data} reraId={reraId} />
      <div className="grid gap-4 xl:grid-cols-2">
        <CourtSearchForm reraId={reraId} />
        <ChargesForm reraId={reraId} cin={data.reg.cin} hasPromoter={data.reg.developerId != null} />
      </div>
      <FindingForm reraId={reraId} />
      <ReviewLists data={data} reraId={reraId} />
      {(data.courtSearches.length > 0 || data.charges.length > 0) && (
        <Card title="Recorded checks">
          {data.courtSearches.length > 0 && (
            <ul className="divide-y divide-line text-sm">
              {data.courtSearches.map((c) => <li key={c.id} className="py-1.5"><span className="text-ink">{c.title}</span> <span className="text-xs text-ink-3">· {c.fetchedAt?.slice(0, 10)} · {c.sourceUrl ? <a href={c.sourceUrl} className="underline" target="_blank" rel="noopener nofollow">{c.sourceName}</a> : c.sourceName}</span></li>)}
            </ul>
          )}
          {data.charges.length > 0 && (
            <ul className="mt-2 divide-y divide-line text-sm">
              {data.charges.map((c, i) => <li key={i} className="wrap-anywhere py-1.5"><span className="font-mono text-xs">{c.chargeId ?? "—"}</span> · {c.status} · <span className="text-ink-2">{scrub(c.lender)}</span></li>)}
            </ul>
          )}
        </Card>
      )}
    </div>
  );
}
