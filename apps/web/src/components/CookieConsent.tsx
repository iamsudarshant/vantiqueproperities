"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { Cookie, X } from "@/components/icons";
import { btn } from "@/components/ui";
import { OPEN_CONSENT_EVENT, saveConsent, useConsent } from "@/lib/consent";
import type { Consent } from "@/lib/consent-shared";
import { toast } from "@/lib/toast";

/**
 * Cookie consent banner and settings dialog (2026-12-27; categories in lib/consent-shared). Shown until the visitor
 * chooses; "Cookie settings" in the footer and on /cookies reopens the dialog. Staff tools (/admin, /field) never
 * show the banner: they use necessary cookies only.
 */
const HIDDEN_PREFIXES = ["/admin", "/field"];

export function CookieConsent() {
  const pathname = usePathname() ?? "/";
  const consent = useConsent();
  const [dialog, setDialog] = useState(false);

  useEffect(() => {
    const open = () => setDialog(true);
    window.addEventListener(OPEN_CONSENT_EVENT, open);
    return () => window.removeEventListener(OPEN_CONSENT_EVENT, open);
  }, []);

  const choose = (c: Consent, message: string) => {
    saveConsent(c);
    setDialog(false);
    toast.success(message);
  };
  const hiddenHere = HIDDEN_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`));
  // undefined: server render / before hydration. Never flash the banner for a visitor who already chose.
  const showBanner = consent === null && !dialog && !hiddenHere;

  return (
    <>
      {showBanner && (
        <section
          aria-label="Cookie consent"
          className="vp-toast fixed inset-x-0 bottom-0 z-50 border-t border-line bg-surface p-4 shadow-lg sm:inset-x-auto sm:bottom-4 sm:left-4 sm:max-w-md sm:rounded-lg sm:border print:hidden"
        >
          <div className="flex items-start gap-3">
            <Cookie size={24} aria-hidden className="mt-0.5 shrink-0 text-accent" />
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-ink">Cookies on Vantique Properties</h2>
              <p className="mt-1 text-sm text-ink-2">
                We use necessary cookies to run the site. With your permission we also remember your preferences (theme,
                map style) and count unique visitors to project pages. No advertising or third-party tracking.{" "}
                <Link href="/cookies" className="font-medium text-accent underline underline-offset-2">Cookie policy</Link>
              </p>
            </div>
          </div>
          <div className="mt-3 flex flex-wrap justify-end gap-2">
            <button type="button" onClick={() => setDialog(true)} className={btn({ variant: "ghost", size: "sm" })}>Choose</button>
            <button type="button" onClick={() => choose({ analytics: false, preferences: false }, "Only necessary cookies are used.")} className={btn({ variant: "secondary", size: "sm" })}>
              Reject optional
            </button>
            <button type="button" onClick={() => choose({ analytics: true, preferences: true }, "Cookie preferences saved.")} className={btn({ variant: "primary", size: "sm" })}>
              Accept all
            </button>
          </div>
        </section>
      )}
      {dialog && <ConsentDialog initial={consent ?? null} onSave={(c) => choose(c, "Cookie preferences saved.")} onClose={() => setDialog(false)} />}
    </>
  );
}

function ConsentDialog({ initial, onSave, onClose }: { initial: Consent | null; onSave: (c: Consent) => void; onClose: () => void }) {
  const id = useId();
  const ref = useRef<HTMLDialogElement>(null);
  const [prefs, setPrefs] = useState(initial?.preferences ?? false);
  const [analytics, setAnalytics] = useState(initial?.analytics ?? false);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    return () => d?.close();
  }, []);
  const row = "flex items-start justify-between gap-4 border-t border-line py-3";
  return (
    <dialog
      ref={ref}
      aria-labelledby={`${id}-title`}
      onClose={onClose}
      onCancel={onClose}
      className="m-auto w-[min(32rem,calc(100vw-2rem))] rounded-xl border border-line bg-surface p-0 text-ink shadow-lg backdrop:bg-ink/40"
    >
      <div className="p-5">
        <div className="flex items-start justify-between gap-3">
          <h2 id={`${id}-title`} className="font-display text-xl font-semibold">Cookie settings</h2>
          <button type="button" onClick={onClose} aria-label="Close cookie settings" className="-m-1 grid h-8 w-8 place-items-center rounded text-ink-3 hover:bg-surface-2 hover:text-ink">
            <X size={18} aria-hidden />
          </button>
        </div>
        <p className="mt-1 text-sm text-ink-2">Choose which optional cookies and storage we may use. You can change this at any time from the footer.</p>
        <div className="mt-4">
          <div className={row}>
            <div>
              <p className="text-sm font-semibold">Necessary</p>
              <p className="text-xs text-ink-2">Sign-in, security, your cookie choice, the compare list and saved searches. Always on.</p>
            </div>
            <span className="shrink-0 text-xs font-medium text-ink-3">Always on</span>
          </div>
          <label className={`${row} cursor-pointer`}>
            <span>
              <span className="block text-sm font-semibold">Preferences</span>
              <span className="block text-xs text-ink-2">Remember your theme, map style and collapsed sections, and keep map pins on this device so the map loads faster.</span>
            </span>
            <input type="checkbox" role="switch" checked={prefs} onChange={(e) => setPrefs(e.target.checked)} className="mt-1 h-5 w-5 shrink-0 accent-[var(--accent)]" />
          </label>
          <label className={`${row} cursor-pointer`}>
            <span>
              <span className="block text-sm font-semibold">Analytics</span>
              <span className="block text-xs text-ink-2">A random visitor id (vp_vid, 12 months) to count unique visitors to project pages. Never shared, no IP address stored.</span>
            </span>
            <input type="checkbox" role="switch" checked={analytics} onChange={(e) => setAnalytics(e.target.checked)} className="mt-1 h-5 w-5 shrink-0 accent-[var(--accent)]" />
          </label>
        </div>
        <div className="mt-4 flex flex-wrap justify-end gap-2 border-t border-line pt-4">
          <button type="button" onClick={() => onSave({ analytics: false, preferences: false })} className={btn({ variant: "ghost", size: "sm" })}>Reject optional</button>
          <button type="button" onClick={() => onSave({ analytics, preferences: prefs })} className={btn({ variant: "secondary", size: "sm" })}>Save choices</button>
          <button type="button" onClick={() => onSave({ analytics: true, preferences: true })} className={btn({ variant: "primary", size: "sm" })}>Accept all</button>
        </div>
      </div>
    </dialog>
  );
}

/** "Cookie settings" link-style button (footer, /cookies). */
export function CookieSettingsButton({ className = "" }: { className?: string }) {
  return (
    <button type="button" onClick={() => window.dispatchEvent(new Event(OPEN_CONSENT_EVENT))} className={className}>
      Cookie settings
    </button>
  );
}
