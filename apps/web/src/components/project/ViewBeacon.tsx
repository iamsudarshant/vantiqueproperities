"use client";

import { useEffect } from "react";

/**
 * Global Privacy Control or Do Not Track as seen by scripts. Browsers that send `Sec-GPC` / `DNT` headers usually
 * send them on the beacon too; this covers the ones that only expose the signal to JavaScript. The server then counts
 * the page view in the aggregate only: no visitor cookie, no per-visitor de-duplication (api/track/project-view).
 */
function privacySignal(): boolean {
  const n = navigator as Navigator & { globalPrivacyControl?: boolean; msDoNotTrack?: string };
  const w = window as Window & { doNotTrack?: string };
  return n.globalPrivacyControl === true || n.doNotTrack === "1" || w.doNotTrack === "1" || n.msDoNotTrack === "1";
}

/** Last beacon per project in this tab, so React Strict Mode's double effect (dev) and quick re-mounts send one. */
const sent = new Map<number, number>();

/**
 * Sends one page-view beacon for a project page after it has rendered in a real browser tab (rendered only for
 * non-staff viewers by app/projects/[slug]/page.tsx). Server prefetches and cached HTML never run this; a
 * speculative prerender waits until the page is actually shown. Counting rules: app/api/track/project-view.
 */
export function ViewBeacon({ projectId }: { projectId: number }) {
  useEffect(() => {
    const send = () => {
      const last = sent.get(projectId) ?? 0;
      if (Date.now() - last < 5_000) return;
      sent.set(projectId, Date.now());
      const data = new URLSearchParams({ p: String(projectId) });
      if (privacySignal()) data.set("np", "1"); // aggregate view only: see api/track/project-view
      try {
        if (navigator.sendBeacon?.("/api/track/project-view", data)) return;
      } catch {
        // fall through to fetch
      }
      fetch("/api/track/project-view", { method: "POST", body: data, keepalive: true, credentials: "same-origin" }).catch(() => {});
    };
    const doc = document as Document & { prerendering?: boolean };
    if (doc.prerendering) {
      document.addEventListener("prerenderingchange", send, { once: true });
      return () => document.removeEventListener("prerenderingchange", send);
    }
    send();
  }, [projectId]);
  return null;
}
