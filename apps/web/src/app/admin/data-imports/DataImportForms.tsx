"use client";

import { useActionState, type ReactNode } from "react";
import { Badge, tableCls, tableWrapCls, tbodyCls, tdCls, thCls } from "@/components/admin/Page";
import { Field, FormMessage, hintId, RequiredNote } from "@/components/admin/Field";
import { SubmitButton } from "@/components/admin/FormControls";
import { FloppyDisk, UploadSimple } from "@/components/icons";
import { inputCls } from "@/components/ui";
import {
  addLitigationAction, addListingAction, addRrAction, importFeedAction, importLitigationAction, importRrAction,
  type FeedImportState, type LitImportState, type MsgState, type RrImportState,
} from "./actions";

const FORUMS: [string, string][] = [
  ["maharera_complaint", "MahaRERA complaint"],
  ["maharera_appeal", "MahaRERA appeal (Appellate Tribunal)"],
  ["ecourts_district", "District / civil court (eCourts)"],
  ["high_court", "Bombay High Court"],
  ["nclt", "NCLT"],
  ["ibbi", "IBBI"],
  ["consumer_commission", "Consumer commission"],
];

const fileCls =
  "block w-full rounded-md border border-dashed border-line-strong bg-surface-2 p-2 text-sm text-ink-2 file:mr-3 file:rounded-md file:border-0 file:bg-surface file:px-3 file:py-2 file:text-sm file:font-semibold file:text-ink hover:file:bg-surface-3";

function FileAndMode({ id, hint }: { id: string; hint: ReactNode }) {
  return (
    <>
      <Field id={id} label="CSV file" required hint={hint}>
        <input id={id} name="file" type="file" accept=".csv,text/csv" required aria-describedby={hintId(id)} className={fileCls} />
      </Field>
      <fieldset>
        <legend className="text-sm font-medium text-ink">Mode</legend>
        <div className="mt-1 flex flex-wrap gap-4 text-sm text-ink">
          <label className="tap inline-flex items-center gap-2"><input type="radio" name="mode" value="dry" defaultChecked /> Dry run (check only)</label>
          <label className="tap inline-flex items-center gap-2"><input type="radio" name="mode" value="commit" /> Import</label>
        </div>
      </fieldset>
    </>
  );
}

function ErrorList({ title, items }: { title: string; items: { rowNum: number; text: string }[] }) {
  if (!items.length) return null;
  return (
    <details className="rounded-md border border-line bg-surface p-3 text-sm">
      <summary className="cursor-pointer font-medium text-ink">{title} ({items.length})</summary>
      <ul className="mt-2 max-h-64 space-y-1 overflow-auto text-xs text-ink-2">
        {items.slice(0, 300).map((e, i) => (
          <li key={`${e.rowNum}-${i}`}>{e.rowNum > 0 && <span className="tabular-nums font-medium text-ink">Row {e.rowNum}: </span>}{e.text}</li>
        ))}
      </ul>
    </details>
  );
}

/* ---------------------------------------------------------------- Litigation */

export function LitigationImportForm() {
  const [state, action] = useActionState<LitImportState, FormData>(importLitigationAction, {});
  const r = state.result;
  return (
    <div className="space-y-4">
      <form action={action} className="space-y-4">
        <FileAndMode
          id="lit-csv"
          hint="Columns: forum, case_no, filing_date, parties, status, next_date, source_url, and rera_id or promoter_legal_name (optional: cin, address). Dates YYYY-MM-DD or DD/MM/YYYY. Judgment text columns are ignored."
        />
        <div className="flex flex-wrap items-center gap-3">
          <SubmitButton pendingLabel="Matching…" icon={<UploadSimple size={20} aria-hidden />}>Check / import</SubmitButton>
          <FormMessage ok={state.ok} message={state.message} />
        </div>
      </form>
      {r && (
        <div className="space-y-3">
          <p className="flex flex-wrap gap-2 text-sm">
            <Badge tone="verified">{r.accepted} auto-accepted (≥ 0.7)</Badge>
            <Badge tone="indicative">{r.pending} to review (&lt; 0.7)</Badge>
            <Badge tone="neutral">{r.unmatched.length} unmatched</Badge>
            <Badge tone="danger">{r.errors.length} invalid</Badge>
            {r.ignoredColumns.length > 0 && <Badge tone="info">ignored: {r.ignoredColumns.join(", ")}</Badge>}
          </p>
          {r.preview.length > 0 && (
            <div className={tableWrapCls}>
              <table className={tableCls}>
                <caption className="sr-only">Match preview</caption>
                <thead>
                  <tr>
                    <th scope="col" className={thCls}>Row</th><th scope="col" className={thCls}>Case</th><th scope="col" className={thCls}>Matched to</th>
                    <th scope="col" className={thCls}>Method</th><th scope="col" className={thCls}>Confidence</th><th scope="col" className={thCls}>Notes</th>
                  </tr>
                </thead>
                <tbody className={tbodyCls}>
                  {r.preview.map((p) => (
                    <tr key={p.rowNum}>
                      <td className={`${tdCls} tabular-nums`}>{p.rowNum}</td>
                      <td className={tdCls}>{p.forum.replace(/_/g, " ")} · {p.caseNo}</td>
                      <td className={tdCls}>{[p.reraId, p.developerName].filter(Boolean).join(" · ") || "—"}</td>
                      <td className={tdCls}>{p.method.replace(/_/g, " ")}</td>
                      <td className={`${tdCls} tabular-nums`}>
                        <Badge tone={p.reviewStatus === "pending" ? "indicative" : "verified"}>{p.confidence.toFixed(2)} {p.reviewStatus === "pending" ? "review" : "accepted"}</Badge>
                      </td>
                      <td className={`${tdCls} text-xs text-ink-2`}>{p.notes.join("; ")}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <ErrorList title="Unmatched rows (not stored)" items={r.unmatched.map((u) => ({ rowNum: u.rowNum, text: `${u.caseNo}: ${u.reason}` }))} />
          <ErrorList title="Invalid rows" items={r.errors.map((e) => ({ rowNum: e.rowNum, text: e.error }))} />
        </div>
      )}
    </div>
  );
}

export function LitigationManualForm() {
  const [state, action] = useActionState<MsgState, FormData>(addLitigationAction, {});
  return (
    <form action={action} className="grid gap-4 md:grid-cols-2">
      <Field id="lm-forum" label="Forum" required>
        <select id="lm-forum" name="forum" required className={inputCls} defaultValue="">
          <option value="" disabled>Choose…</option>
          {FORUMS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
      </Field>
      <Field id="lm-case" label="Case number" required>
        <input id="lm-case" name="caseNo" required maxLength={120} className={inputCls} />
      </Field>
      <Field id="lm-target" label="Project or promoter" required className="md:col-span-2"
        hint="A RERA ID (P51800046272), the promoter's CIN/LLPIN, its developer id (#123) or its exact registered legal name. Never a person's name.">
        <input id="lm-target" name="target" required maxLength={300} aria-describedby={hintId("lm-target")} className={inputCls} />
      </Field>
      <Field id="lm-url" label="Source link" required className="md:col-span-2" hint="The official case-status page or order PDF. Only the link is stored, never the judgment text.">
        <input id="lm-url" name="sourceUrl" type="url" required inputMode="url" maxLength={1000} aria-describedby={hintId("lm-url")} className={inputCls} />
      </Field>
      <Field id="lm-filed" label="Filing date">
        <input id="lm-filed" name="filingDate" type="date" className={inputCls} />
      </Field>
      <Field id="lm-next" label="Next hearing date">
        <input id="lm-next" name="nextDate" type="date" className={inputCls} />
      </Field>
      <Field id="lm-status" label="Status">
        <input id="lm-status" name="status" maxLength={120} placeholder="Pending" className={inputCls} />
      </Field>
      <Field id="lm-parties" label="Parties">
        <input id="lm-parties" name="parties" maxLength={1000} placeholder="Complainant v. Promoter" className={inputCls} />
      </Field>
      <div className="flex flex-wrap items-center gap-3 md:col-span-2">
        <SubmitButton pendingLabel="Saving…" icon={<FloppyDisk size={20} aria-hidden />}>Save case</SubmitButton>
        <RequiredNote />
        <FormMessage ok={state.ok} message={state.message} />
      </div>
    </form>
  );
}

/* ---------------------------------------------------------------- Listings */

export function FeedImportForm() {
  const [state, action] = useActionState<FeedImportState, FormData>(importFeedAction, {});
  const r = state.result;
  return (
    <div className="space-y-4">
      <form action={action} className="space-y-4">
        <Field id="feed-licence" label="Licence / agreement reference" required hint="The agreement under which the feed provider supplies this data. Stored on every row.">
          <input id="feed-licence" name="licenceRef" required minLength={3} maxLength={200} aria-describedby={hintId("feed-licence")} className={inputCls} />
        </Field>
        <FileAndMode
          id="feed-csv"
          hint="Columns: portal, listing_url, rera_no, config_label, carpet_sqft_claimed, price_min, price_max, price_per_sqft, possession_claimed, amenities (separated by | or ;). Rows whose rera_no is not a registration are rejected."
        />
        <label className="tap flex items-start gap-2 text-sm text-ink">
          <input type="checkbox" name="licenceConfirm" value="yes" required className="mt-1" />
          <span>This file comes from a licensed feed that permits this use. It was not scraped from a listing portal.</span>
        </label>
        <div className="flex flex-wrap items-center gap-3">
          <SubmitButton pendingLabel="Checking…" icon={<UploadSimple size={20} aria-hidden />}>Check / import</SubmitButton>
          <FormMessage ok={state.ok} message={state.message} />
        </div>
      </form>
      {r && (
        <div className="space-y-3">
          <p className="flex flex-wrap gap-2 text-sm">
            <Badge tone="verified">{r.accepted} accepted</Badge>
            <Badge tone="danger">{r.rejected.length} rejected</Badge>
            <Badge tone="indicative">{r.conflicts} mismatch(es) with MahaRERA</Badge>
          </p>
          <ErrorList title="Mismatches (MahaRERA wins)" items={r.conflictSamples.map((c) => ({ rowNum: 0, text: `${c.reraId} · ${c.portal}: ${c.detail}` }))} />
          <ErrorList title="Rejected rows" items={r.rejected.map((e) => ({ rowNum: e.rowNum, text: e.error }))} />
        </div>
      )}
    </div>
  );
}

export function ListingManualForm() {
  const [state, action] = useActionState<MsgState, FormData>(addListingAction, {});
  const f = (name: string, label: string, opts: { required?: boolean; hint?: string; type?: string; inputMode?: "numeric" | "url"; placeholder?: string } = {}) => (
    <Field id={`ml-${name}`} label={label} required={opts.required} hint={opts.hint}>
      <input id={`ml-${name}`} name={name} required={opts.required} type={opts.type ?? "text"} inputMode={opts.inputMode} placeholder={opts.placeholder}
        aria-describedby={opts.hint ? hintId(`ml-${name}`) : undefined} className={inputCls} />
    </Field>
  );
  return (
    <form action={action} className="grid gap-4 md:grid-cols-2">
      {f("rera_no", "RERA number", { required: true, placeholder: "P51800046272" })}
      {f("portal", "Portal / source", { required: true })}
      <div className="md:col-span-2">{f("listing_url", "Listing URL", { required: true, type: "url", inputMode: "url", hint: "The page must show this RERA number." })}</div>
      {f("config_label", "Configuration", { placeholder: "2 BHK" })}
      {f("carpet_sqft_claimed", "Claimed carpet area (sq ft)", { inputMode: "numeric" })}
      {f("price_min", "Price from (₹)", { inputMode: "numeric" })}
      {f("price_max", "Price to (₹)", { inputMode: "numeric" })}
      {f("price_per_sqft", "Price per sq ft (₹)", { inputMode: "numeric" })}
      {f("possession_claimed", "Possession claimed", { placeholder: "Dec 2027" })}
      <div className="md:col-span-2">{f("amenities", "Amenities", { placeholder: "Gym | Pool | Clubhouse" })}</div>
      <div className="flex flex-wrap items-center gap-3 md:col-span-2">
        <SubmitButton pendingLabel="Saving…" icon={<FloppyDisk size={20} aria-hidden />}>Save listing</SubmitButton>
        <RequiredNote />
        <FormMessage ok={state.ok} message={state.message} />
      </div>
    </form>
  );
}

/* ---------------------------------------------------------------- Ready reckoner */

export function RrImportForm() {
  const [state, action] = useActionState<RrImportState, FormData>(importRrAction, {});
  const r = state.result;
  return (
    <div className="space-y-4">
      <form action={action} className="space-y-4">
        <FileAndMode
          id="rr-csv"
          hint="Columns: year, district, taluka, village, zone, rate_per_sqm (₹ per sq m), source_ref (the official ASR publication and page). A village or a zone is required."
        />
        <div className="flex flex-wrap items-center gap-3">
          <SubmitButton pendingLabel="Checking…" icon={<UploadSimple size={20} aria-hidden />}>Check / import</SubmitButton>
          <FormMessage ok={state.ok} message={state.message} />
        </div>
      </form>
      {r && <ErrorList title="Invalid rows" items={r.errors.map((e) => ({ rowNum: e.rowNum, text: e.error }))} />}
    </div>
  );
}

export function RrManualForm() {
  const [state, action] = useActionState<MsgState, FormData>(addRrAction, {});
  return (
    <form action={action} className="grid gap-4 md:grid-cols-3">
      <Field id="rr-year" label="Year" required>
        <input id="rr-year" name="year" required inputMode="numeric" pattern="\d{4}" placeholder="2025" className={inputCls} />
      </Field>
      <Field id="rr-district" label="District" required>
        <input id="rr-district" name="district" required maxLength={120} className={inputCls} />
      </Field>
      <Field id="rr-taluka" label="Taluka">
        <input id="rr-taluka" name="taluka" maxLength={120} className={inputCls} />
      </Field>
      <Field id="rr-village" label="Village">
        <input id="rr-village" name="village" maxLength={160} className={inputCls} />
      </Field>
      <Field id="rr-zone" label="Zone / sub-zone">
        <input id="rr-zone" name="zone" maxLength={120} className={inputCls} />
      </Field>
      <Field id="rr-rate" label="Rate (₹ per sq m)" required>
        <input id="rr-rate" name="rate_per_sqm" required inputMode="numeric" className={inputCls} />
      </Field>
      <Field id="rr-src" label="Source reference" required className="md:col-span-3" hint="The official ready-reckoner publication: title or URL and page.">
        <input id="rr-src" name="source_ref" required minLength={5} maxLength={1000} aria-describedby={hintId("rr-src")} className={inputCls} />
      </Field>
      <div className="flex flex-wrap items-center gap-3 md:col-span-3">
        <SubmitButton pendingLabel="Saving…" icon={<FloppyDisk size={20} aria-hidden />}>Save rate</SubmitButton>
        <RequiredNote />
        <FormMessage ok={state.ok} message={state.message} />
      </div>
    </form>
  );
}
