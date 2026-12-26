"use client";

import { useEffect, useState } from "react";
import { Desktop, Moon, Sun } from "@/components/icons";
import { THEME_KEY } from "./ThemeScript";
import { hasConsent } from "@/lib/consent";

type Pref = "system" | "light" | "dark";
const NEXT: Record<Pref, Pref> = { system: "light", light: "dark", dark: "system" };
const LABEL: Record<Pref, string> = { system: "Theme: system", light: "Theme: light", dark: "Theme: dark" };

function apply(pref: Pref) {
  const dark = pref === "dark" || (pref === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
}

function readPref(): Pref {
  try {
    const v = localStorage.getItem(THEME_KEY);
    return v === "light" || v === "dark" ? v : "system";
  } catch {
    return "system";
  }
}

/** Cycles system → light → dark; the choice is kept in localStorage and follows the OS while on "system". */
export function ThemeToggle({ className = "" }: { className?: string }) {
  const [pref, setPref] = useState<Pref | null>(null);

  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const sync = () => {
      const p = readPref();
      setPref(p);
      apply(p);
    };
    const t = setTimeout(sync, 0);
    const onOs = () => readPref() === "system" && apply("system");
    mq.addEventListener("change", onOs);
    window.addEventListener("storage", sync);
    return () => {
      clearTimeout(t);
      mq.removeEventListener("change", onOs);
      window.removeEventListener("storage", sync);
    };
  }, []);

  const current = pref ?? "system";
  const next = NEXT[current];
  const Icon = current === "dark" ? Moon : current === "light" ? Sun : Desktop;
  return (
    <button
      type="button"
      onClick={() => {
        try {
          // Remembered only with preference consent (lib/consent); otherwise it applies to this page view.
          if (hasConsent("preferences")) localStorage.setItem(THEME_KEY, next);
        } catch {
          // not saved: applies to this page only
        }
        setPref(next);
        apply(next);
      }}
      aria-label={`${LABEL[current]}. Switch to ${next}.`}
      title={`${LABEL[current]} (click for ${next})`}
      className={`tap grid h-9 w-9 place-items-center rounded-md text-ink-2 transition-colors duration-150 hover:bg-surface-2 hover:text-ink ${className}`}
    >
      <Icon size={20} aria-hidden />
    </button>
  );
}
