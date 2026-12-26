"use client";

import { useSyncExternalStore } from "react";
import { CONSENT_COOKIE, CONSENT_MAX_AGE_S, NO_CONSENT, parseConsent, serializeConsent, type Consent } from "./consent-shared";

/** Browser side of the cookie consent (lib/consent-shared). */
const listeners = new Set<() => void>();
let cached: { raw: string; value: Consent | null } | null = null;

function readRaw(): string {
  if (typeof document === "undefined") return "";
  const m = document.cookie.split("; ").find((c) => c.startsWith(`${CONSENT_COOKIE}=`));
  return m ? decodeURIComponent(m.slice(CONSENT_COOKIE.length + 1)) : "";
}

/** The saved choice, or null when the visitor has not chosen yet. */
export function getConsent(): Consent | null {
  const raw = readRaw();
  if (!cached || cached.raw !== raw) cached = { raw, value: parseConsent(raw) };
  return cached.value;
}

export function hasConsent(category: keyof Consent): boolean {
  return (getConsent() ?? NO_CONSENT)[category];
}

/** Optional storage this site writes on the visitor's device (cleared when the category is refused). */
const PREFERENCE_KEYS = ["vp-theme", "vp.basemap.v1"];
const PREFERENCE_PREFIXES = ["vp.sec.v1."];

export function saveConsent(c: Consent) {
  const secure = window.location.protocol === "https:" ? "; Secure" : "";
  document.cookie = `${CONSENT_COOKIE}=${serializeConsent(c)}; Max-Age=${CONSENT_MAX_AGE_S}; Path=/; SameSite=Lax${secure}`;
  if (!c.preferences) clearPreferenceStorage();
  cached = null;
  listeners.forEach((l) => l());
}

function clearPreferenceStorage() {
  try {
    for (const k of PREFERENCE_KEYS) localStorage.removeItem(k);
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k && PREFERENCE_PREFIXES.some((p) => k.startsWith(p))) localStorage.removeItem(k);
    }
  } catch {
    // storage blocked: nothing stored
  }
  void import("./pin-cache").then((m) => m.clearPinCache());
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

/** Current consent for components; undefined during server rendering, null before a choice. */
export function useConsent(): Consent | null | undefined {
  return useSyncExternalStore(subscribe, getConsent, () => undefined);
}

/** Opens the cookie settings dialog (footer link, /cookies page). */
export const OPEN_CONSENT_EVENT = "vp:open-cookie-settings";
export function openConsentSettings() {
  window.dispatchEvent(new Event(OPEN_CONSENT_EVENT));
}
