"use client";

import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { MagnifyingGlass, X } from "@/components/icons";
import { btn } from "@/components/ui";
import type { Suggestion } from "@/lib/projects";
import { withTimeout } from "@/lib/fetch-timeout";

const KIND_ORDER: Suggestion["kind"][] = ["project", "locality", "developer", "rera"];
const GROUP_LABEL: Record<Suggestion["kind"], string> = { project: "Projects", developer: "Developers", locality: "Areas", rera: "RERA IDs" };

/** Search with suggestions (projects, developers, areas, RERA IDs). Enter without a selection = full-text filter. */
export function SearchBox({ initial = "", onSubmitText, className = "" }: { initial?: string; onSubmitText: (q: string) => void; className?: string }) {
  const router = useRouter();
  const [q, setQ] = useState(initial);
  const [items, setItems] = useState<Suggestion[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const listId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const abort = useRef<AbortController | null>(null);

  useEffect(() => {
    if (q.trim().length < 2) return;
    const t = setTimeout(async () => {
      abort.current?.abort();
      abort.current = new AbortController();
      try {
        const res = await fetch(`/api/search/suggest?q=${encodeURIComponent(q)}`, { signal: withTimeout(abort.current.signal, 10_000) });
        if (res.ok) setItems(((await res.json()) as { items: Suggestion[] }).items);
      } catch {
        // aborted or offline
      }
    }, 180);
    return () => clearTimeout(t);
  }, [q]);

  // Suggestions only apply to queries of 2+ characters (derived, not stored), grouped by kind in a fixed order.
  const shown = q.trim().length < 2 ? [] : KIND_ORDER.flatMap((k) => items.filter((s) => s.kind === k));
  const groups = KIND_ORDER.map((k) => ({ kind: k, items: shown.map((s, i) => ({ s, i })).filter((x) => x.s.kind === k) })).filter((g) => g.items.length > 0);
  const expanded = open && shown.length > 0;

  function choose(s: Suggestion) {
    setOpen(false);
    router.push(s.href);
  }

  function clear() {
    setQ("");
    setItems([]);
    setActive(-1);
    inputRef.current?.focus();
    if (initial) onSubmitText("");
  }

  return (
    <div className={`relative ${className}`}>
      <form
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          if (active >= 0 && shown[active]) choose(shown[active]);
          else {
            setOpen(false);
            onSubmitText(q.trim());
          }
        }}
      >
        <label htmlFor={`${listId}-input`} className="sr-only">Search projects, developers, areas or RERA ID</label>
        <MagnifyingGlass size={20} aria-hidden className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-3" />
        <input
          ref={inputRef}
          id={`${listId}-input`}
          type="text"
          inputMode="search"
          enterKeyHint="search"
          value={q}
          autoComplete="off"
          spellCheck={false}
          placeholder="Project, developer, area or RERA ID"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={expanded}
          aria-controls={listId}
          aria-activedescendant={expanded && active >= 0 ? `${listId}-${active}` : undefined}
          onChange={(e) => {
            setQ(e.target.value);
            setOpen(true);
            setActive(-1);
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => setTimeout(() => setOpen(false), 150)}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setOpen(true);
              setActive((a) => Math.min(shown.length - 1, a + 1));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setActive((a) => Math.max(-1, a - 1));
            } else if (e.key === "Escape") {
              if (expanded) e.stopPropagation();
              setOpen(false);
              setActive(-1);
            }
          }}
          className="tap block h-11 w-full rounded-lg border border-line-strong/70 bg-surface pl-10 pr-11 text-sm text-ink shadow-sm outline-none transition-colors duration-150 placeholder:text-ink-3 hover:border-line-strong focus:border-accent focus:ring-3 focus:ring-accent/15"
        />
        {q && (
          <button
            type="button"
            onClick={clear}
            aria-label="Clear search"
            className={btn({ variant: "ghost", size: "sm", className: "absolute right-1 top-1/2 w-9 -translate-y-1/2 px-0" })}
          >
            <X size={16} aria-hidden />
          </button>
        )}
      </form>
      {/* Listbox stays in the DOM so aria-controls always points at a real element. */}
      <ul
        id={listId}
        role="listbox"
        aria-label="Search suggestions"
        hidden={!expanded}
        className="absolute z-50 mt-2 max-h-80 w-full overflow-auto rounded-lg border border-line bg-surface py-1.5 shadow-lg"
      >
        {groups.map((g) => (
          <li key={g.kind} role="presentation">
            <p id={`${listId}-g-${g.kind}`} role="presentation" className="px-3 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-2">
              {GROUP_LABEL[g.kind]}
            </p>
            <ul role="group" aria-labelledby={`${listId}-g-${g.kind}`}>
              {g.items.map(({ s, i }) => (
                <li
                  key={`${s.kind}-${s.href}-${i}`}
                  id={`${listId}-${i}`}
                  role="option"
                  aria-selected={i === active}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    choose(s);
                  }}
                  onMouseEnter={() => setActive(i)}
                  className={`tap flex cursor-pointer flex-col justify-center px-3 py-2 text-sm ${i === active ? "bg-accent-soft" : "hover:bg-surface-2"}`}
                >
                  <span className="truncate text-ink">{s.label}</span>
                  {s.sub && <span className="truncate text-xs text-ink-2">{s.sub}</span>}
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
    </div>
  );
}
