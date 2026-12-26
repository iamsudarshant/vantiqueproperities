"use client";

import { useEffect, useRef, useState, type MouseEvent } from "react";
import { openSectionFor, setAllSections } from "@/components/Collapsible";
import { CaretDown, CaretUp, CircleDashed, LockSimple } from "@/components/icons";

/** "locked": the section is not public (lib/access); its id points at the locked placeholder, not the module. */
export type NavItem = { id: string; n: number; label: string; state: "ok" | "missing" | "team" | "locked" };

/**
 * Sticky section navigation for the 20 dossier modules.
 *  - Mobile/tablet (< lg): a horizontal, scroll-snapping chip bar under the site header.
 *  - Desktop (≥ lg): a left rail.
 * The current module (IntersectionObserver) gets aria-current; modules without data carry a "not available" marker and
 * locked modules a lock with the text "Locked". Solid background, no backdrop blur (contract C7: it sits over the map).
 */
export function DossierNav({ items }: { items: NavItem[] }) {
  const [active, setActive] = useState(items[0]?.id ?? "");
  const barRef = useRef<HTMLUListElement>(null);

  useEffect(() => {
    const els = items.map((i) => document.getElementById(i.id)).filter((e): e is HTMLElement => !!e);
    if (!els.length || typeof IntersectionObserver === "undefined") return;
    const visible = new Map<string, number>();
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting) visible.set(e.target.id, e.boundingClientRect.top);
          else visible.delete(e.target.id);
        }
        const first = items.find((i) => visible.has(i.id));
        if (first) setActive(first.id);
      },
      { rootMargin: "-120px 0px -55% 0px", threshold: 0 },
    );
    els.forEach((e) => io.observe(e));
    return () => io.disconnect();
  }, [items]);

  // Keep the active chip in view in the mobile bar (no smooth scroll when reduced motion is requested).
  useEffect(() => {
    const bar = barRef.current;
    const chip = bar?.querySelector<HTMLElement>(`[data-nav="${active}"]`);
    if (!bar || !chip || bar.offsetParent === null) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    bar.scrollTo({ left: chip.offsetLeft - 16, behavior: reduce ? "auto" : "smooth" });
  }, [active]);

  // A nav click expands the target module (if collapsed) before scrolling to it.
  const go = (e: MouseEvent<HTMLAnchorElement>, id: string) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    openSectionFor(id);
    requestAnimationFrame(() => {
      const el = document.getElementById(id);
      if (!el) return;
      const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      el.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
      window.history.replaceState(window.history.state, "", `#${id}`);
      el.querySelector<HTMLElement>("h2")?.focus?.({ preventScroll: true });
    });
  };

  const allBtn = "tap inline-flex min-h-11 items-center gap-1 whitespace-nowrap rounded-md px-1.5 text-xs font-medium text-ink-2 hover:bg-surface hover:text-ink";
  const allControls = (
    <div role="group" aria-label="All dossier sections" className="flex shrink-0 items-center gap-1">
      <button type="button" className={allBtn} onClick={() => setAllSections(true)}>
        <CaretDown size={14} aria-hidden />
        Expand all
      </button>
      <button type="button" className={allBtn} onClick={() => setAllSections(false)}>
        <CaretUp size={14} aria-hidden />
        Collapse all
      </button>
    </div>
  );

  const marker = (s: NavItem["state"]) =>
    s === "missing" ? (
      <><CircleDashed size={14} aria-hidden className="shrink-0 text-ink-3" /><span className="sr-only"> (not available)</span></>
    ) : s === "team" ? (
      <><LockSimple size={14} aria-hidden className="shrink-0 text-ink-3" /><span className="sr-only"> (team only)</span></>
    ) : s === "locked" ? (
      <><LockSimple size={14} aria-hidden className="shrink-0 text-ink-3" /><span className="sr-only"> (Locked)</span></>
    ) : null;

  return (
    <nav aria-label="Dossier sections" className="sticky top-14 z-20 -mx-4 border-b border-line bg-surface/95 px-4 py-2 lg:top-[72px] lg:mx-0 lg:max-h-[calc(100dvh-88px)] lg:self-start lg:overflow-y-auto lg:border-0 lg:bg-transparent lg:p-0">
      <p className="mb-1 hidden px-3 text-[11px] font-semibold uppercase tracking-[0.12em] text-accent lg:block">Due diligence</p>
      <div className="mb-2 hidden px-1 lg:block">{allControls}</div>
      <div className="mb-1 flex justify-end lg:hidden">{allControls}</div>
      {/* Mobile chip bar */}
      <ul ref={barRef} className="relative flex snap-x snap-mandatory gap-2 overflow-x-auto scroll-px-4 pb-1 lg:hidden">
        {items.map((i) => {
          const on = i.id === active;
          return (
            <li key={i.id} className="shrink-0 snap-start">
              <a
                href={`#${i.id}`}
                onClick={(e) => go(e, i.id)}
                data-nav={i.id}
                aria-current={on ? "true" : undefined}
                className={`tap relative inline-flex min-h-11 items-center gap-1.5 whitespace-nowrap rounded-full border px-3 text-sm font-medium transition-colors duration-150 ${
                  on ? "border-navy bg-navy text-on-accent" : "border-line-strong/80 bg-surface text-ink-2 hover:border-accent/60 hover:text-ink"
                }`}
              >
                <span className={`tabular-nums text-xs ${on ? "text-on-accent/80" : "text-ink-3"}`}>{String(i.n).padStart(2, "0")}</span>
                {i.label}
                {!on && marker(i.state)}
              </a>
            </li>
          );
        })}
      </ul>
      {/* Desktop rail */}
      <ol className="hidden space-y-0.5 lg:block">
        {items.map((i) => {
          const on = i.id === active;
          return (
            <li key={i.id}>
              <a
                href={`#${i.id}`}
                onClick={(e) => go(e, i.id)}
                aria-current={on ? "true" : undefined}
                className={`flex min-h-9 items-center gap-2 rounded-md border-l-2 px-3 py-1.5 text-sm transition-colors duration-150 ${
                  on ? "border-accent bg-accent-soft font-medium text-accent-strong" : "border-transparent text-ink-2 hover:bg-surface hover:text-ink"
                }`}
              >
                <span className={`w-5 shrink-0 tabular-nums text-xs ${on ? "text-accent-strong" : "text-ink-3"}`}>{String(i.n).padStart(2, "0")}</span>
                <span className="min-w-0 flex-1">{i.label}</span>
                {marker(i.state)}
              </a>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
