"use client";

import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { CaretDown } from "./icons";
import { hasConsent } from "@/lib/consent";

/**
 * Collapsible section (owner request 2026-11-18): every card/section with a heading can be collapsed.
 *  - Expanded by default; the viewer's choice is remembered per section in localStorage (try/catch: private windows).
 *  - Disclosure button with aria-expanded / aria-controls and a chevron; 44 px target.
 *  - Collapsed content stays mounted (`hidden`), so maps keep their state (they resize themselves when shown).
 *  - Window events: `vp:sections` {open} expands/collapses all (dossier "Expand all"), `vp:section-open` {id} expands
 *    the section containing that id (section nav). A URL hash pointing inside a collapsed section expands it.
 */
export const SECTIONS_EVENT = "vp:sections";
export const SECTION_OPEN_EVENT = "vp:section-open";

/** localStorage scope: the page type, not the record ("/projects/x" → "projects", "/admin/projects/1" → "admin/projects"). */
function scopeOf(pathname: string): string {
  const segs = pathname.split("/").filter(Boolean);
  return (segs[0] === "admin" ? segs.slice(0, 2) : segs.slice(0, 1)).join("/") || "home";
}
const storageKey = (id: string) => `vp.sec.v1.${scopeOf(typeof window === "undefined" ? "" : window.location.pathname)}.${id}`;

function readCollapsed(id: string): boolean {
  try {
    return window.localStorage.getItem(storageKey(id)) === "0";
  } catch {
    return false;
  }
}
function writeCollapsed(id: string, collapsed: boolean) {
  try {
    if (collapsed && hasConsent("preferences")) window.localStorage.setItem(storageKey(id), "0");
    else window.localStorage.removeItem(storageKey(id));
  } catch {
    // storage unavailable: the choice lasts for this page view only
  }
}

/** Expands every section that contains the element with this id (used before scrolling to it). */
export function openSectionFor(id: string) {
  window.dispatchEvent(new CustomEvent(SECTION_OPEN_EVENT, { detail: { id } }));
}
export function setAllSections(open: boolean) {
  window.dispatchEvent(new CustomEvent(SECTIONS_EVENT, { detail: { open } }));
}

export function Collapsible({
  id, title, header, children, as: Tag = "section", className = "", bodyClassName = "", labelledBy, headerClassName = "flex items-start gap-2", buttonClassName = "",
}: {
  /** Section id (also the storage key). Without it the state is not remembered. */
  id?: string;
  /** Plain-text title for the button's accessible name ("Collapse section: …"). */
  title: string;
  header: ReactNode;
  children: ReactNode;
  as?: "section" | "div";
  className?: string;
  bodyClassName?: string;
  labelledBy?: string;
  headerClassName?: string;
  buttonClassName?: string;
}) {
  const uid = useId();
  const bodyId = `${id ?? uid}-body`;
  const rootRef = useRef<HTMLElement>(null);
  const [open, setOpen] = useState(true);

  const apply = useCallback(
    (next: boolean, persist = true) => {
      setOpen(next);
      if (persist && id) writeCollapsed(id, !next);
      // No synthetic window resize (perf, spec §10): MapLibre watches its own container with a ResizeObserver, so a
      // map inside resizes itself when the section is shown again, and nothing else on the page re-lays out.
    },
    [id],
  );

  useEffect(() => {
    const contains = (target: string) => {
      if (!target || !rootRef.current) return false;
      const el = document.getElementById(target);
      return !!el && (el === rootRef.current || rootRef.current.contains(el));
    };
    // Restore the viewer's choice; a hash pointing into this section wins.
    const hash = decodeURIComponent(window.location.hash.slice(1));
    if (id && readCollapsed(id) && !contains(hash)) setOpen(false);
    const onAll = (e: Event) => apply(!!(e as CustomEvent<{ open: boolean }>).detail?.open);
    const onOne = (e: Event) => {
      if (contains((e as CustomEvent<{ id: string }>).detail?.id ?? "")) apply(true);
    };
    const onHash = () => {
      if (contains(decodeURIComponent(window.location.hash.slice(1)))) apply(true);
    };
    window.addEventListener(SECTIONS_EVENT, onAll);
    window.addEventListener(SECTION_OPEN_EVENT, onOne);
    window.addEventListener("hashchange", onHash);
    return () => {
      window.removeEventListener(SECTIONS_EVENT, onAll);
      window.removeEventListener(SECTION_OPEN_EVENT, onOne);
      window.removeEventListener("hashchange", onHash);
    };
  }, [id, apply]);

  return (
    <Tag ref={rootRef as never} id={id} aria-labelledby={labelledBy} className={className} data-collapsible={open ? "open" : "closed"}>
      <div className={headerClassName}>
        <div className="min-w-0 flex-1">{header}</div>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={() => apply(!open)}
          className={`tap -mr-1 inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-md text-ink-2 transition-colors duration-150 hover:bg-surface-2 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${buttonClassName}`}
        >
          <CaretDown size={20} aria-hidden className={`transition-transform duration-150 motion-reduce:transition-none ${open ? "" : "-rotate-90"}`} />
          <span className="sr-only">{open ? "Collapse" : "Expand"} section: {title}</span>
        </button>
      </div>
      <div id={bodyId} hidden={!open} className={bodyClassName}>
        {children}
      </div>
    </Tag>
  );
}
