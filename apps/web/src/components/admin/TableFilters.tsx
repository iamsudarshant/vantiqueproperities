"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, useTransition, type FormEvent } from "react";
import { ArrowCounterClockwise, Funnel, MagnifyingGlass } from "../icons";
import { btn, inputCls, labelCls } from "../ui";

/**
 * One filter bar for every admin table. Filters live in the URL (shareable, survive refresh); the server parses
 * them with src/lib/admin-filters.ts and applies them in SQL. Selects/dates apply on change, search ~300 ms after
 * typing stops (or on submit). Below md the bar collapses into a "Filters" disclosure.
 */
export type FilterOption = { value: string; label: string };
export type FilterField =
  | { kind: "search"; label: string; placeholder?: string }
  | { kind: "select"; name: string; label: string; options: FilterOption[]; allLabel?: string }
  | { kind: "dates"; label?: string }
  | { kind: "range"; label: string; min: number; max: number; step: number }
  | { kind: "sort"; options: FilterOption[] };

const DEBOUNCE_MS = 300;

export function TableFilters({
  fields, values, keep = {}, label = "Filter table", resultLabel,
}: {
  fields: FilterField[];
  /** Current filter params (filterParams(parsed)). */
  values: Record<string, string>;
  /** Fixed params to preserve (e.g. a tab chosen with segment links). */
  keep?: Record<string, string>;
  label?: string;
  /** e.g. "1,234 matching rows", announced politely. */
  resultLabel?: string;
}) {
  const router = useRouter();
  const pathname = usePathname() ?? "";
  const uid = useId();
  const [pending, start] = useTransition();
  const [state, setState] = useState<Record<string, string>>(values);
  const [open, setOpen] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const valuesKey = JSON.stringify(values);

  // URL changed elsewhere (pager, segment link, back button): resync the controls (state adjusted during render).
  const [syncedKey, setSyncedKey] = useState(valuesKey);
  if (syncedKey !== valuesKey) {
    setSyncedKey(valuesKey);
    setState(values);
  }
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  const navigate = (next: Record<string, string>) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries({ ...keep, ...next })) if (v !== "" && v != null && k !== "page") p.set(k, v);
    const qs = p.toString();
    start(() => router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false }));
  };
  const set = (name: string, value: string, debounce = false) => {
    const next = { ...state, [name]: value };
    setState(next);
    if (timer.current) clearTimeout(timer.current);
    if (debounce) timer.current = setTimeout(() => navigate(next), DEBOUNCE_MS);
    else navigate(next);
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (timer.current) clearTimeout(timer.current);
    navigate(state);
  };
  const reset = () => {
    if (timer.current) clearTimeout(timer.current);
    setState({});
    navigate({});
  };

  const active = Object.entries(values).filter(([k]) => k !== "sort" && k !== "dir").length;
  const panelId = `${uid}-panel`;

  return (
    <div className="space-y-2">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((o) => !o)}
        className={btn({ variant: "secondary", className: "w-full justify-between md:hidden" })}
      >
        <span className="inline-flex items-center gap-1.5"><Funnel size={20} aria-hidden />Filters</span>
        {active > 0 && <span className="rounded-full bg-navy px-2 text-xs text-on-accent tabular-nums">{active} active</span>}
      </button>
      <form
        id={panelId}
        role="search"
        aria-label={label}
        onSubmit={submit}
        className={`${open ? "flex" : "hidden"} flex-col gap-3 rounded-lg border border-line bg-surface p-3 shadow-xs md:flex md:flex-row md:flex-wrap md:items-end md:p-4`}
      >
        {fields.map((f, i) => {
          const id = `${uid}-${i}`;
          switch (f.kind) {
            case "search":
              return (
                <div key={id} className="min-w-0 md:w-72">
                  <label htmlFor={id} className={labelCls}>{f.label}</label>
                  <div className="relative mt-1">
                    <MagnifyingGlass size={16} aria-hidden className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-3" />
                    <input
                      id={id} name="q" type="search" maxLength={100} autoComplete="off" placeholder={f.placeholder}
                      value={state.q ?? ""} onChange={(e) => set("q", e.target.value, true)}
                      className={`${inputCls} tap pl-9`}
                    />
                  </div>
                </div>
              );
            case "select":
              return (
                <div key={id}>
                  <label htmlFor={id} className={labelCls}>{f.label}</label>
                  <select id={id} name={f.name} value={state[f.name] ?? ""} onChange={(e) => set(f.name, e.target.value)} className={`${inputCls} tap mt-1 md:w-auto`}>
                    <option value="">{f.allLabel ?? "All"}</option>
                    {f.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                  </select>
                </div>
              );
            case "dates":
              return (
                <fieldset key={id} className="min-w-0">
                  <legend className={labelCls}>{f.label ?? "Date"}</legend>
                  <div className="mt-1 flex items-center gap-2">
                    <label htmlFor={`${id}-from`} className="sr-only">From</label>
                    <input id={`${id}-from`} type="date" value={state.from ?? ""} onChange={(e) => set("from", e.target.value)} className={`${inputCls} tap md:w-40`} />
                    <span aria-hidden className="text-ink-3">–</span>
                    <label htmlFor={`${id}-to`} className="sr-only">To</label>
                    <input id={`${id}-to`} type="date" value={state.to ?? ""} onChange={(e) => set("to", e.target.value)} className={`${inputCls} tap md:w-40`} />
                  </div>
                </fieldset>
              );
            case "range":
              return (
                <fieldset key={id} className="min-w-0">
                  <legend className={labelCls}>{f.label}</legend>
                  <div className="mt-1 flex items-center gap-2">
                    <label htmlFor={`${id}-min`} className="sr-only">Minimum</label>
                    <input id={`${id}-min`} type="number" inputMode="decimal" min={f.min} max={f.max} step={f.step} placeholder="min"
                      value={state.min ?? ""} onChange={(e) => set("min", e.target.value, true)} className={`${inputCls} tap tabular-nums md:w-24`} />
                    <span aria-hidden className="text-ink-3">–</span>
                    <label htmlFor={`${id}-max`} className="sr-only">Maximum</label>
                    <input id={`${id}-max`} type="number" inputMode="decimal" min={f.min} max={f.max} step={f.step} placeholder="max"
                      value={state.max ?? ""} onChange={(e) => set("max", e.target.value, true)} className={`${inputCls} tap tabular-nums md:w-24`} />
                  </div>
                </fieldset>
              );
            case "sort":
              return (
                <div key={id} className="flex items-end gap-2">
                  <div>
                    <label htmlFor={id} className={labelCls}>Sort by</label>
                    <select id={id} value={state.sort ?? f.options[0]?.value ?? ""} onChange={(e) => set("sort", e.target.value)} className={`${inputCls} tap mt-1 md:w-auto`}>
                      {f.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                    </select>
                  </div>
                  <div>
                    <label htmlFor={`${id}-dir`} className={labelCls}>Order</label>
                    <select id={`${id}-dir`} value={state.dir ?? "desc"} onChange={(e) => set("dir", e.target.value)} className={`${inputCls} tap mt-1 md:w-auto`}>
                      <option value="desc">Descending</option>
                      <option value="asc">Ascending</option>
                    </select>
                  </div>
                </div>
              );
          }
        })}
        <div className="flex items-center gap-2">
          <button type="submit" className={btn({ variant: "secondary", className: "tap" })} disabled={pending}>
            <Funnel size={20} aria-hidden />Apply
          </button>
          <button type="button" onClick={reset} className={btn({ variant: "ghost", className: "tap" })} disabled={pending}>
            <ArrowCounterClockwise size={20} aria-hidden />Reset
          </button>
        </div>
        {resultLabel && <p role="status" className="text-xs text-ink-3 md:ml-auto md:self-center tabular-nums">{pending ? "Updating…" : resultLabel}</p>}
      </form>
    </div>
  );
}
