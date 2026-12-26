"use client";

import { useEffect, useState } from "react";
import { ChatCircleText } from "@/components/icons";
import { btn } from "@/components/ui";
import { useCompare } from "@/lib/compare-store";

const TRAY = '[role="region"][aria-label="Compare tray"]';

/**
 * Mobile-only bottom call-to-action that scrolls to the enquiry form.
 * The compare tray is also fixed to the bottom (z-40), so this bar measures it and sits directly above it.
 * The bar hides while the form itself is on screen.
 */
export function MobileEnquireBar({ targetId = "enquire" }: { targetId?: string }) {
  const compareItems = useCompare();
  const [offset, setOffset] = useState(0);
  const [formVisible, setFormVisible] = useState(false);

  useEffect(() => {
    let ro: ResizeObserver | null = null;
    const frame = requestAnimationFrame(() => {
      const tray = document.querySelector<HTMLElement>(TRAY);
      if (!tray) {
        setOffset(0);
        return;
      }
      const measure = () => setOffset(tray.isConnected ? Math.ceil(tray.getBoundingClientRect().height) : 0);
      measure();
      ro = new ResizeObserver(measure);
      ro.observe(tray);
    });
    return () => {
      cancelAnimationFrame(frame);
      ro?.disconnect();
    };
  }, [compareItems.length]);

  useEffect(() => {
    const target = document.getElementById(targetId);
    if (!target || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(([e]) => setFormVisible(e.isIntersecting), { threshold: 0.1 });
    io.observe(target);
    return () => io.disconnect();
  }, [targetId]);

  return (
    <div
      className={`fixed inset-x-0 z-40 border-t border-line bg-surface px-4 py-2 transition-opacity duration-150 lg:hidden ${formVisible ? "pointer-events-none opacity-0" : "opacity-100"}`}
      style={{ bottom: offset }}
      inert={formVisible}
    >
      <div className="mx-auto flex max-w-6xl items-center justify-between gap-3">
        <p className="text-sm text-ink-2">Questions on price or a site visit?</p>
        <a
          href={`#${targetId}`}
          className={btn({ variant: "primary", className: "shrink-0" })}
          onClick={(e) => {
            const target = document.getElementById(targetId);
            if (!target) return;
            e.preventDefault();
            const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
            target.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
            target.querySelector<HTMLElement>("select, input:not([type=hidden]):not([tabindex='-1']), textarea")?.focus({ preventScroll: true });
            history.replaceState(null, "", `#${targetId}`);
          }}
        >
          <ChatCircleText size={20} aria-hidden />
          Enquire
        </a>
      </div>
    </div>
  );
}
