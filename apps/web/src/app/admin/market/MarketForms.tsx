"use client";

import { useActionState, useState } from "react";
import { Field, FormMessage, hintId, RequiredNote } from "@/components/admin/Field";
import { SubmitButton } from "@/components/admin/FormControls";
import { FloppyDisk, Trash } from "@/components/icons";
import { inputCls, labelCls } from "@/components/ui";
import { CONFIG_ROWS, CONFIG_SUGGESTIONS, type EntryDefaults } from "@/lib/market/form";
import { MARKET_SOURCES } from "@/lib/market/sources";
import { dismissNewProjectAction, saveMarketEntryAction, withdrawMarketEntryAction, type MarketMsg } from "./actions";

const SOURCES = MARKET_SOURCES.filter((s) => s.manual);
const cellCls = `${inputCls} min-w-0`;

/**
 * Manual capture: staff read a page (developer site, brochure, MahaRERA, or a portal whose terms allow reading)
 * and record the facts with the URL. Remounted after each save so the next entry starts clean.
 */
export function MarketEntryForm({ projectId, defaults, today }: { projectId: number; defaults: EntryDefaults; today: string }) {
  const [state, action] = useActionState<MarketMsg, FormData>(saveMarketEntryAction, {});
  return (
    <div className="space-y-3">
      <EntryFields key={state.savedAt ?? "new"} projectId={projectId} defaults={state.savedAt ? { ...defaults, configs: [], prefillNote: null, sourceUrl: "" } : defaults} today={today} action={action} />
      <FormMessage ok={state.ok} message={state.message} />
    </div>
  );
}

function EntryFields({ projectId, defaults, today, action }: { projectId: number; defaults: EntryDefaults; today: string; action: (f: FormData) => void }) {
  const [sourceCode, setSourceCode] = useState(defaults.sourceCode);
  const src = SOURCES.find((s) => s.code === sourceCode);
  const rows = Array.from({ length: CONFIG_ROWS }, (_, k) => defaults.configs[k] ?? { label: "", carpetMin: "", carpetMax: "", priceMin: "", priceMax: "" });
  return (
    <form action={action} className="space-y-5">
      <input type="hidden" name="projectId" value={projectId} />
      {defaults.prefillNote && (
        <p className="rounded-md bg-indicative-soft p-3 text-sm text-indicative-strong">{defaults.prefillNote}</p>
      )}

      <div className="grid gap-4 md:grid-cols-2">
        <Field id="mk-source" label="Source site" required hint={src?.verdict}>
          <select id="mk-source" name="sourceCode" required value={sourceCode} onChange={(e) => setSourceCode(e.target.value)} aria-describedby={hintId("mk-source")} className={inputCls}>
            {SOURCES.map((s) => (
              <option key={s.code} value={s.code}>{s.name}{s.publicDisplay ? "" : " (internal only)"}</option>
            ))}
          </select>
        </Field>
        <Field id="mk-url" label="Source URL" required hint="The exact page you read. It is cited next to the value.">
          <input id="mk-url" name="sourceUrl" type="url" inputMode="url" required maxLength={1000} defaultValue={defaults.sourceUrl} placeholder="https://" aria-describedby={hintId("mk-url")} className={inputCls} />
        </Field>
        <Field id="mk-date" label="Date read" required>
          <input id="mk-date" name="observedOn" type="date" required max={today} defaultValue={today} className={inputCls} />
        </Field>
        <Field id="mk-poss" label="Possession" hint="As stated on the page, e.g. Dec 2027 or Ready to move.">
          <input id="mk-poss" name="possession" maxLength={40} defaultValue={defaults.possession} aria-describedby={hintId("mk-poss")} className={inputCls} />
        </Field>
      </div>

      <fieldset className="space-y-3">
        <legend className={labelCls}>Project price</legend>
        <div className="grid gap-4 md:grid-cols-4">
          <Field id="mk-pmin" label="Price from" hint="e.g. 85 L, 1.25 Cr or 12500000">
            <input id="mk-pmin" name="priceMin" maxLength={30} defaultValue={defaults.priceMin} aria-describedby={hintId("mk-pmin")} className={inputCls} />
          </Field>
          <Field id="mk-pmax" label="Price to">
            <input id="mk-pmax" name="priceMax" maxLength={30} defaultValue={defaults.priceMax} className={inputCls} />
          </Field>
          <Field id="mk-basis" label="Price basis">
            <select id="mk-basis" name="priceBasis" defaultValue={defaults.priceBasis} className={inputCls}>
              <option value="unknown">Not stated</option>
              <option value="all_inclusive">All-inclusive (taxes, stamp duty)</option>
              <option value="base">Base / agreement value</option>
            </select>
          </Field>
          <div className="flex items-end pb-2">
            <label className="inline-flex items-center gap-2 text-sm text-ink">
              <input type="checkbox" name="priceOnRequest" defaultChecked={defaults.priceOnRequest} className="h-4 w-4 accent-accent" />
              Price on request
            </label>
          </div>
        </div>
      </fieldset>

      <fieldset>
        <legend className={labelCls}>Configurations and carpet areas</legend>
        <p className="mt-1 text-xs text-ink-3">Carpet area only (not built-up or saleable). One row per configuration; use a range for several unit sizes. Leave unused rows empty.</p>
        <datalist id="mk-config-labels">{CONFIG_SUGGESTIONS.map((c) => <option key={c} value={c} />)}</datalist>
        <div className="mt-2 overflow-x-auto">
          <table className="w-full min-w-[760px] border-separate border-spacing-x-2 border-spacing-y-1 text-sm">
            <caption className="sr-only">Configurations</caption>
            <thead className="text-left text-xs text-ink-2">
              <tr>
                <th scope="col" className="font-medium">Type</th>
                <th scope="col" className="font-medium">Carpet from</th>
                <th scope="col" className="font-medium">Carpet to</th>
                <th scope="col" className="font-medium">Unit</th>
                <th scope="col" className="font-medium">Price from</th>
                <th scope="col" className="font-medium">Price to</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, k) => (
                <tr key={k}>
                  <td><input name={`cfg${k}_label`} list="mk-config-labels" maxLength={40} defaultValue={r.label} aria-label={`Configuration ${k + 1} type`} placeholder={k === 0 ? "2 BHK" : undefined} className={cellCls} /></td>
                  <td><input name={`cfg${k}_cmin`} inputMode="decimal" maxLength={10} defaultValue={r.carpetMin} aria-label={`Configuration ${k + 1} carpet from`} placeholder={k === 0 ? "450" : undefined} className={cellCls} /></td>
                  <td><input name={`cfg${k}_cmax`} inputMode="decimal" maxLength={10} defaultValue={r.carpetMax} aria-label={`Configuration ${k + 1} carpet to`} placeholder={k === 0 ? "520" : undefined} className={cellCls} /></td>
                  <td>
                    <select name={`cfg${k}_unit`} defaultValue="sqft" aria-label={`Configuration ${k + 1} area unit`} className={cellCls}>
                      <option value="sqft">sq ft</option>
                      <option value="sqm">sq m</option>
                    </select>
                  </td>
                  <td><input name={`cfg${k}_pmin`} maxLength={30} defaultValue={r.priceMin} aria-label={`Configuration ${k + 1} price from`} className={cellCls} /></td>
                  <td><input name={`cfg${k}_pmax`} maxLength={30} defaultValue={r.priceMax} aria-label={`Configuration ${k + 1} price to`} className={cellCls} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </fieldset>

      <Field id="mk-notes" label="Notes" hint="Anything a reviewer should know (offer validity, tower, which units are left). Do not paste page text.">
        <textarea id="mk-notes" name="notes" rows={2} maxLength={1000} aria-describedby={hintId("mk-notes")} className={inputCls} />
      </Field>

      <div className="space-y-2 text-sm text-ink">
        <label className="flex items-start gap-2">
          <input type="checkbox" name="reraShownOnPage" className="mt-0.5 h-4 w-4 accent-accent" />
          The page shows this project&apos;s MahaRERA number
        </label>
        <label className="flex items-start gap-2">
          <input type="checkbox" name="confirmed" required className="mt-0.5 h-4 w-4 accent-accent" />
          I read these values on the source page myself today or on the date above, and copied no text or images.
        </label>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton pendingLabel="Saving…" icon={<FloppyDisk size={20} aria-hidden />}>Save entry</SubmitButton>
        <RequiredNote />
        {src && !src.publicDisplay && <span className="text-xs text-ink-3">{src.name} entries are kept for staff reference and never shown publicly.</span>}
      </div>
    </form>
  );
}

export function WithdrawForm({ group }: { group: string }) {
  const [state, action] = useActionState<MarketMsg, FormData>(withdrawMarketEntryAction, {});
  if (state.ok) return <FormMessage ok message={state.message} />;
  return (
    <form action={action} className="flex flex-wrap items-center gap-2">
      <input type="hidden" name="group" value={group} />
      <input name="reason" required minLength={3} maxLength={300} placeholder="Reason" aria-label="Reason for withdrawing" className={`${inputCls} h-8 w-36 text-xs`} />
      <SubmitButton pendingLabel="…" variant="ghost" size="sm" confirm="Withdraw this entry? It is removed from the site; the audit log keeps a copy." icon={<Trash size={16} aria-hidden />}>
        Withdraw
      </SubmitButton>
      <FormMessage ok={state.ok} message={state.message} />
    </form>
  );
}

export function DismissNewProjectForm({ reraId }: { reraId: string }) {
  const [state, action] = useActionState<MarketMsg, FormData>(dismissNewProjectAction, {});
  if (state.ok) return <FormMessage ok message={state.message} />;
  return (
    <form action={action}>
      <input type="hidden" name="reraId" value={reraId} />
      <SubmitButton pendingLabel="…" variant="ghost" size="sm" icon={<Trash size={16} aria-hidden />}>Dismiss</SubmitButton>
      <FormMessage ok={state.ok} message={state.message} />
    </form>
  );
}
