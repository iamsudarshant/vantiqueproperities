"use client";

import { useId, useSyncExternalStore } from "react";
import { ArrowCounterClockwise, X } from "@/components/icons";
import { btn, inputCls, labelCls, sectionLabelCls } from "@/components/ui";
import { cascadePatch, filtersToParams, PROJECT_TYPES, SORTS, TYPE_LABEL, type Filters, type StatusGroup } from "@/lib/filters";
import type { FacetOption, FilterFacets, LocationFacets } from "@/lib/projects";

export type AreaTree = {
  districts: Array<{ name: string; slug: string; activeProjects: number; children: Array<{ name: string; slug: string; level: string; activeProjects: number }> }>;
  zones: Array<{ name: string; slug: string }>;
};

export const STATUS_OPTS: Array<{ v: StatusGroup; label: string; hint: string }> = [
  { v: "active", label: "Ongoing", hint: "incl. extended" },
  { v: "completed", label: "Completed", hint: "" },
  { v: "inactive", label: "Lapsed / other", hint: "lapsed, deregistered, abeyance" },
];

const SORT_LABEL: Record<(typeof SORTS)[number], string> = {
  relevance: "Recommended (Malad to Borivali first)",
  completion_asc: "Completion: soonest",
  completion_desc: "Completion: latest",
  units_desc: "Most units",
  registered_desc: "Recently registered",
  name_asc: "Name A–Z",
};

const YEARS = Array.from({ length: 2036 - 2016 + 1 }, (_, i) => 2016 + i);
const UNIT_STEPS = [20, 50, 100, 250, 500, 1000];

/**
 * Year options for the completion dropdowns, narrowed by the other filters (owner request 2026-11-24). With counts,
 * "From" lists years that still leave projects up to the chosen "To" (count = projects completing in that year or
 * later), and "To" the reverse; years with no project are left out, except the one already chosen. Without counts
 * (still loading, or completion is locked) the fixed range is shown.
 */
export function yearOptions(years: FilterFacets["years"] | undefined | null, f: Pick<Filters, "from" | "to">) {
  if (!years?.length) return { from: YEARS.map((y) => ({ y, n: null as number | null })), to: YEARS.map((y) => ({ y, n: null as number | null })) };
  const hist = years.map((o) => ({ y: Number(o.value), n: o.n }));
  const sum = (lo: number, hi: number) => hist.reduce((s, h) => (h.y >= lo && h.y <= hi ? s + h.n : s), 0);
  const keep = (list: Array<{ y: number; n: number | null }>, chosen: number | null) =>
    chosen != null && !list.some((o) => o.y === chosen) ? [...list, { y: chosen, n: 0 }].sort((a, b) => a.y - b.y) : list;
  const from = hist.filter((h) => h.n > 0 && (f.to == null || h.y <= f.to)).map((h) => ({ y: h.y, n: sum(h.y, f.to ?? 9999) }));
  const to = hist.filter((h) => h.n > 0 && (f.from == null || h.y >= f.from)).map((h) => ({ y: h.y, n: sum(f.from ?? 0, h.y) }));
  return { from: keep(from, f.from), to: keep(to, f.to) };
}

/**
 * Quick completion ranges (owner request 2026-12-26: "completion date range"), by registered completion year from
 * the current year. They only set the From / To years below, which stay editable.
 */
export function completionPresets(now = new Date()): Array<{ key: string; label: string; from: number | null; to: number | null }> {
  const y = now.getFullYear();
  return [
    { key: "1y", label: `By ${y + 1}`, from: y, to: y + 1 },
    { key: "3y", label: `${y + 1}–${y + 3}`, from: y + 1, to: y + 3 },
    { key: "later", label: `${y + 4} or later`, from: y + 4, to: null },
    { key: "past", label: `Before ${y}`, from: null, to: y - 1 },
  ];
}

/** n for an option from the facet list (0 when the list is present but lacks it; null when there are no counts). */
function countOf(list: FacetOption[] | null | undefined, value: string): number | null {
  if (!list) return null;
  return list.find((o) => o.value === value)?.n ?? 0;
}
const withN = (label: string, n: number | null) => (n == null ? label : `${label} (${n.toLocaleString("en-IN")})`);

/** True when any filter (or the sort / search text) differs from the defaults. */
export function hasNonDefaultFilters(f: Filters): boolean {
  return filtersToParams({ ...f, page: 1 }).toString() !== "";
}

export type ActiveFilter = { key: string; label: string; remove: Partial<Filters> };

/** Applied filters as removable chips (sort is not a filter, so it is not listed). */
export function activeFilters(f: Filters, areas: AreaTree, facets?: LocationFacets | null): ActiveFilter[] {
  const out: ActiveFilter[] = [];
  if (f.q) out.push({ key: "q", label: `Search: “${f.q}”`, remove: { q: "" } });
  for (const s of f.status) {
    const o = STATUS_OPTS.find((x) => x.v === s);
    out.push({ key: `status-${s}`, label: `Status: ${o?.label ?? s}`, remove: { status: f.status.filter((x) => x !== s) } });
  }
  for (const t of f.type) out.push({ key: `type-${t}`, label: TYPE_LABEL[t] ?? t, remove: { type: f.type.filter((x) => x !== t) } });
  const district = areas.districts.find((d) => d.slug === f.district);
  if (f.district) out.push({ key: "district", label: district?.name ?? f.district, remove: cascadePatch("district", null) });
  if (f.taluka) {
    const t = district?.children.find((c) => c.slug === f.taluka);
    out.push({ key: "taluka", label: t?.name ?? f.taluka, remove: cascadePatch("taluka", null) });
  }
  if (f.locality) {
    const l = facets?.localities.find((o) => o.value === f.locality);
    out.push({ key: "locality", label: `Locality: ${l?.label ?? `PIN ${f.locality}`}`, remove: cascadePatch("locality", null) });
  }
  if (f.village) out.push({ key: "village", label: `Village: ${facets?.villages.find((o) => o.value === f.village)?.label ?? f.village}`, remove: { village: null } });
  if (f.view) out.push({ key: "view", label: "In the map area", remove: { view: null } });
  if (f.zone) out.push({ key: "zone", label: areas.zones.find((z) => z.slug === f.zone)?.name ?? "Navi Mumbai only", remove: { zone: null } });
  if (f.developer) out.push({ key: "developer", label: `Developer: ${f.developer}`, remove: { developer: null } });
  if (f.from) out.push({ key: "from", label: `Completion from ${f.from}`, remove: { from: null } });
  if (f.to) out.push({ key: "to", label: `Completion until ${f.to}`, remove: { to: null } });
  if (f.minUnits) out.push({ key: "minUnits", label: `${f.minUnits.toLocaleString("en-IN")}+ units`, remove: { minUnits: null } });
  if (f.located) out.push({ key: "located", label: "Has a map location", remove: { located: false } });
  return out;
}

const rowCls = "tap -mx-2 flex items-center gap-2.5 rounded-md px-2 py-1.5 text-sm text-ink transition-colors duration-150 hover:bg-surface-2";
const checkCls = "h-4 w-4 shrink-0 accent-accent";
const legendCls = `${sectionLabelCls} mb-3`;
const selectCls = `${inputCls} mt-1.5`;

export function FilterPanel({ f, areas, facets, options = null, onChange, onReset, showHeader = true }: {
  f: Filters;
  areas: AreaTree;
  /** Taluka / Locality / Village options for the chosen district (null while loading or without a district). */
  facets?: LocationFacets | null;
  /**
   * Counts for the other options, narrowed by every other chosen filter (lib/projects filterFacets): options with no
   * matching project are hidden or disabled. Null while the first counts load (static options, no counts).
   */
  options?: FilterFacets | null;
  onChange: (patch: Partial<Filters>) => void;
  onReset: () => void;
  /** The mobile sheet has its own title and reset action. */
  showHeader?: boolean;
}) {
  const id = useId();
  // Controls stay disabled until hydrated: a choice made earlier would be reset by React (controlled selects) and
  // replayed as an empty value, silently clearing the filter.
  const hydrated = useSyncExternalStore(noopSubscribe, () => true, () => false);
  const district = areas.districts.find((d) => d.slug === f.district);
  const toggle = <T extends string>(list: T[], v: T): T[] => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  const yearError = f.from != null && f.to != null && f.from > f.to;
  const years = yearOptions(options?.years, f);
  const districts = options ? areas.districts.filter((d) => d.slug === f.district || (countOf(options.districts, d.slug) ?? 0) > 0) : areas.districts;
  const units = options?.units ? UNIT_STEPS.filter((n) => n === f.minUnits || (countOf(options.units, String(n)) ?? 0) > 0) : UNIT_STEPS;

  return (
    <fieldset disabled={!hydrated} className="m-0 min-w-0 space-y-6 border-0 p-0">
      {showHeader && (
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-lg font-semibold text-ink">Filters</h2>
          <button type="button" onClick={onReset} disabled={!hasNonDefaultFilters(f)} className={btn({ variant: "ghost", size: "sm" })}>
            <ArrowCounterClockwise size={16} aria-hidden />
            Reset
          </button>
        </div>
      )}

      <fieldset>
        <legend className={legendCls}>Location</legend>
        <div className="space-y-3">
          <div>
            <label htmlFor={`${id}-area`} className={labelCls}>Area <span className="font-normal text-ink-3">(taluka or ward, any district)</span></label>
            <select
              id={`${id}-area`}
              className={selectCls}
              value={f.district && f.taluka ? `${f.district}/${f.taluka}` : ""}
              onChange={(e) => {
                const [d, t] = e.target.value.split("/");
                onChange(d && t ? { ...cascadePatch("district", d), taluka: t } : cascadePatch("district", null));
              }}
            >
              <option value="">All areas</option>
              {areas.districts.filter((d) => d.children.length > 0).map((d) => (
                <optgroup key={d.slug} label={d.name}>
                  {[...d.children].sort((a, b) => a.name.localeCompare(b.name)).map((c) => (
                    <option key={c.slug} value={`${d.slug}/${c.slug}`}>{c.name}</option>
                  ))}
                </optgroup>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor={`${id}-district`} className={labelCls}>District</label>
            <select id={`${id}-district`} className={selectCls} value={f.district ?? ""} onChange={(e) => onChange(cascadePatch("district", e.target.value))}>
              <option value="">All MMR districts</option>
              {districts.map((d) => (
                <option key={d.slug} value={d.slug}>
                  {options ? withN(d.name, countOf(options.districts, d.slug)) : `${d.name} (${d.activeProjects.toLocaleString("en-IN")} ongoing)`}
                </option>
              ))}
            </select>
          </div>
          {district && <LocationCascade f={f} district={district} facets={facets} onChange={onChange} idPrefix={id} />}
          {areas.zones.length > 0 && (
            <label className={rowCls}>
              <input type="checkbox" className={checkCls} checked={f.zone === "navi-mumbai"} onChange={(e) => onChange({ zone: e.target.checked ? "navi-mumbai" : null })} />
              <span>Navi Mumbai only <span className="text-xs text-ink-3">(pincode rule, indicative)</span></span>
            </label>
          )}
        </div>
      </fieldset>

      <fieldset className="border-t border-line pt-5">
        <legend className={legendCls}>Registry status</legend>
        <div className="space-y-0.5">
          {STATUS_OPTS.map((o) => {
            const n = countOf(options?.statuses, o.v);
            const empty = n === 0 && !f.status.includes(o.v);
            return (
              <label key={o.v} className={`${rowCls}${empty ? " opacity-50" : ""}`}>
                <input type="checkbox" className={checkCls} checked={f.status.includes(o.v)} disabled={empty} onChange={() => onChange({ status: toggle(f.status, o.v) })} />
                <span>
                  {o.label}{o.hint && <span className="ml-1.5 text-xs text-ink-3">{o.hint}</span>}
                  {n != null && <span className="ml-1.5 text-xs tabular-nums text-ink-3">({fmtN(n)})</span>}
                </span>
              </label>
            );
          })}
        </div>
        {f.status.length === 0 && <p className="mt-2 text-xs text-ink-2">No status selected: showing every status.</p>}
      </fieldset>

      <fieldset className="border-t border-line pt-5">
        <legend className={legendCls}>Project type</legend>
        <div className="space-y-0.5">
          {PROJECT_TYPES.map((t) => {
            const n = countOf(options?.types, t);
            const empty = n === 0 && !f.type.includes(t);
            return (
              <label key={t} className={`${rowCls}${empty ? " opacity-50" : ""}`}>
                <input type="checkbox" className={checkCls} checked={f.type.includes(t)} disabled={empty} onChange={() => onChange({ type: toggle(f.type, t) })} />
                <span>
                  {TYPE_LABEL[t]}
                  {n != null && <span className="ml-1.5 text-xs tabular-nums text-ink-3">({fmtN(n)})</span>}
                </span>
              </label>
            );
          })}
        </div>
      </fieldset>

      <fieldset className="border-t border-line pt-5" aria-describedby={yearError ? `${id}-year-err` : undefined}>
        <legend className={legendCls}>Expected completion (as registered)</legend>
        <div className="mb-3 flex flex-wrap gap-1.5" role="group" aria-label="Quick completion ranges">
          {completionPresets().map((p) => {
            const on = f.from === p.from && f.to === p.to;
            return (
              <button
                key={p.key}
                type="button"
                aria-pressed={on}
                onClick={() => onChange(on ? { from: null, to: null } : { from: p.from, to: p.to })}
                className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors duration-150 ${on ? "border-accent bg-accent text-on-accent" : "border-line bg-surface text-ink-2 hover:bg-surface-2 hover:text-ink"}`}
              >
                {p.label}
              </button>
            );
          })}
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label htmlFor={`${id}-from`} className={labelCls}>From year</label>
            <select id={`${id}-from`} aria-invalid={yearError || undefined} className={selectCls} value={f.from ?? ""} onChange={(e) => onChange({ from: e.target.value ? Number(e.target.value) : null })}>
              <option value="">Any</option>
              {years.from.map(({ y, n }) => <option key={y} value={y}>{withN(String(y), n)}</option>)}
            </select>
          </div>
          <div>
            <label htmlFor={`${id}-to`} className={labelCls}>To year</label>
            <select id={`${id}-to`} aria-invalid={yearError || undefined} className={selectCls} value={f.to ?? ""} onChange={(e) => onChange({ to: e.target.value ? Number(e.target.value) : null })}>
              <option value="">Any</option>
              {years.to.map(({ y, n }) => <option key={y} value={y}>{withN(String(y), n)}</option>)}
            </select>
          </div>
        </div>
        {yearError && <p id={`${id}-year-err`} className="mt-2 text-xs text-danger">“From” is after “To”, so no project can match.</p>}
      </fieldset>

      <fieldset className="border-t border-line pt-5">
        <legend className={legendCls}>Size and data</legend>
        <div className="space-y-3">
          <div>
            <label htmlFor={`${id}-units`} className={labelCls}>Minimum units</label>
            <select id={`${id}-units`} className={selectCls} value={f.minUnits ?? ""} onChange={(e) => onChange({ minUnits: e.target.value ? Number(e.target.value) : null })}>
              <option value="">Any</option>
              {units.map((n) => <option key={n} value={n}>{withN(`${n.toLocaleString("en-IN")}+`, countOf(options?.units, String(n)))}</option>)}
            </select>
          </div>
          <label className={rowCls}>
            <input type="checkbox" className={checkCls} checked={f.located} onChange={(e) => onChange({ located: e.target.checked })} />
            <span>Only projects with a map location</span>
          </label>
          {f.developer && (
            <div className="flex items-center justify-between gap-2 rounded-md border border-line bg-surface-2 py-1 pl-3 pr-1">
              <p className="min-w-0 text-sm text-ink">
                <span className="block text-xs text-ink-2">Developer</span>
                <span className="block truncate">{f.developer}</span>
              </p>
              <button type="button" onClick={() => onChange({ developer: null })} aria-label="Clear developer filter" className={btn({ variant: "ghost", size: "sm", className: "shrink-0" })}>
                <X size={16} aria-hidden />
                Clear
              </button>
            </div>
          )}
        </div>
      </fieldset>

      <div className="border-t border-line pt-5">
        <label htmlFor={`${id}-sort`} className={labelCls}>Sort results by</label>
        <select id={`${id}-sort`} className={selectCls} value={f.sort} onChange={(e) => onChange({ sort: e.target.value as Filters["sort"] })}>
          {SORTS.map((s) => <option key={s} value={s}>{SORT_LABEL[s]}</option>)}
        </select>
      </div>
    </fieldset>
  );
}

const noopSubscribe = () => () => {};

const fmtN = (n: number) => n.toLocaleString("en-IN");

/**
 * Optional dropdowns after District (owner request 2026-11-18): Taluka → Locality (PIN code area) → Village.
 * Options come from the database for the chosen parent (and the other filters); a level with no options is hidden,
 * except when a value is already chosen (so it can always be cleared).
 */
function LocationCascade({ f, district, facets, onChange, idPrefix }: {
  f: Filters;
  district: AreaTree["districts"][number];
  facets?: LocationFacets | null;
  onChange: (patch: Partial<Filters>) => void;
  idPrefix: string;
}) {
  const talukas = facets?.talukas ?? district.children.map((c) => ({ value: c.slug, label: c.name, n: c.activeProjects }));
  const withCurrent = (opts: Array<{ value: string; label: string; n: number }>, cur: string | null, label: (v: string) => string) =>
    cur && !opts.some((o) => o.value === cur) ? [{ value: cur, label: label(cur), n: 0 }, ...opts] : opts;
  const tal = withCurrent(talukas, f.taluka, (v) => district.children.find((c) => c.slug === v)?.name ?? v);
  const loc = withCurrent(facets?.localities ?? [], f.locality, (v) => `PIN ${v}`);
  const vil = withCurrent(facets?.villages ?? [], f.village, (v) => v);
  const loading = !facets;
  return (
    <>
      {tal.length > 0 && (
        <div>
          <label htmlFor={`${idPrefix}-taluka`} className={labelCls}>Taluka or ward <span className="font-normal text-ink-3">(optional)</span></label>
          <select id={`${idPrefix}-taluka`} className={selectCls} value={f.taluka ?? ""} onChange={(e) => onChange(cascadePatch("taluka", e.target.value))}>
            <option value="">All talukas / wards</option>
            {tal.map((o) => <option key={o.value} value={o.value}>{o.label} ({fmtN(o.n)})</option>)}
          </select>
        </div>
      )}
      {(loc.length > 0 || loading) && (
        <div>
          <label htmlFor={`${idPrefix}-locality`} className={labelCls}>Locality <span className="font-normal text-ink-3">(PIN code area, optional)</span></label>
          <select id={`${idPrefix}-locality`} className={selectCls} value={f.locality ?? ""} disabled={loading && !f.locality} onChange={(e) => onChange(cascadePatch("locality", e.target.value))}>
            <option value="">{loading ? "Loading localities…" : "All localities"}</option>
            {loc.map((o) => <option key={o.value} value={o.value}>{o.label} ({fmtN(o.n)})</option>)}
          </select>
        </div>
      )}
      {vil.length > 0 && (
        <div>
          <label htmlFor={`${idPrefix}-village`} className={labelCls}>Village <span className="font-normal text-ink-3">(as filed with MahaRERA, optional)</span></label>
          <select id={`${idPrefix}-village`} className={selectCls} value={f.village ?? ""} onChange={(e) => onChange(cascadePatch("village", e.target.value))}>
            <option value="">All villages</option>
            {vil.map((o) => <option key={o.value} value={o.value}>{o.label} ({fmtN(o.n)})</option>)}
          </select>
          <p className="mt-1 text-xs text-ink-3">Only projects with a detailed MahaRERA filing list a village.</p>
        </div>
      )}
    </>
  );
}
